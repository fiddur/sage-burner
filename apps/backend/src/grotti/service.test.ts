import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DbHandle } from '../db/index.ts'
import type { Notifier } from '../push/notify.ts'
import type { MovePantry, PantryCopy, SyncPantry } from './service.ts'

import { createDb, runMigrations } from '../db/index.ts'
import { accountRole, grottiList, grottiSetting, pantryItem } from '../db/schema.ts'
import { givens } from './burn.testing.ts'
import { createFakeGrottiHttp } from './http.testing.ts'
import {
  CLOSE_WAIT_MS,
  createGrotti,
  LIST_WAIT_MS,
  REFRESH_WAIT_MS,
  SOON_MS,
  TROUBLED_WAIT_MS,
} from './service.ts'
import { grottiSettingFor } from './setting.ts'

const NOW = new Date('2026-09-18T12:00:00.000Z')

let handle: DbHandle
let server: ReturnType<typeof createFakeGrottiHttp>
let logged: { trouble: Record<string, unknown>; doing: string }[] = []

beforeEach(() => {
  handle = createDb({ url: ':memory:' })
  runMigrations(handle)
  server = createFakeGrottiHttp()
  logged = []
})

afterEach(() => {
  vi.useRealTimers()
  handle.close()
})

const held = () => {
  let settle: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    settle = resolve
  })

  return { promise, settle: () => settle() }
}

const moved: MovePantry = async ({ db, now }) => {
  await db.update(grottiSetting).set({ moved_at: now().toISOString() })

  return { ok: true }
}

const build = async (
  over: Partial<PantryCopy> = {},
  setting: Partial<typeof grottiSetting.$inferInsert> = {},
  notify: Notifier = async () => undefined,
) => {
  await givens(handle.db).connection({ ...server.issue(), ...setting })
  const sync = vi.fn<SyncPantry>(async () => ({ ok: true }))
  const own = logged
  const grotti = createGrotti({
    db: handle.db,
    http: server.http,
    now: () => NOW,
    log: (trouble, doing) => own.push({ trouble, doing }),
    pantry: { sync, move: moved, apply: () => undefined, ...over },
    notify,
  })

  return { grotti, sync }
}

const asked = (end: string) => server.requests.filter(({ url }) => url.endsWith(end)).length

const givenList = async () => {
  const list = server.fake.addList('Food')
  const given = givens(handle.db)
  const burn = await given.burn()
  await given.tied(burn, list.id, 2)
  await given.line(await given.sitting(burn))

  return list
}

const NOT_MOVED = { moved_at: null }

describe('the link that the pantry goes through', () => {
  it('works once the pantry has been moved, whether or not Grotti answers', async () => {
    const { grotti } = await build()
    server.goesDown(true)

    expect(await grotti.link.working()).toMatchObject({ household_id: 'house' })
  })

  it('does nothing before a household is chosen', async () => {
    const { grotti, sync } = await build({}, { ...NOT_MOVED, household_id: null })
    await grotti.link.refresh()
    await grotti.tick()

    expect(await grotti.link.working()).toBeUndefined()
    expect(sync).not.toHaveBeenCalled()
    expect(server.requests).toEqual([])
  })

  it('reads once for all who ask at the same time, and again for who comes after', async () => {
    const { grotti, sync } = await build()
    await Promise.all([grotti.link.refresh(), grotti.link.refresh(), grotti.link.refresh()])
    expect(sync).toHaveBeenCalledTimes(1)

    await grotti.link.refresh()
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it('does not wait longer than a page should', async () => {
    const slow = held()
    const { grotti } = await build({
      sync: async () => {
        await slow.promise

        return { ok: true }
      },
    })
    vi.useFakeTimers()
    let done = false
    const refreshed = grotti.link.refresh().then(() => {
      done = true
    })

    await vi.advanceTimersByTimeAsync(REFRESH_WAIT_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await refreshed
    expect(done).toBe(true)
    slow.settle()
  })

  it('never throws, and goes on with the next', async () => {
    const sync = vi.fn<SyncPantry>(async () => ({ ok: true })).mockRejectedValueOnce(new Error('disk full'))
    const { grotti } = await build({ sync })

    await expect(grotti.link.refresh()).resolves.toBe(true)
    expect(logged).toHaveLength(1)
    await grotti.link.refresh()
    expect(sync).toHaveBeenCalledTimes(2)
  })
})

describe('one thing at a time', () => {
  it('reads the pantry before any list when it has just been connected again', async () => {
    const { grotti, sync } = await build({}, { seen: 0 })
    sync.mockImplementation(async ({ db }) => {
      await db.update(grottiSetting).set({ moved_at: null })

      return { ok: true, has_to_move_again: true }
    })
    const list = await givenList()
    await grotti.read(list.id)

    expect(sync).toHaveBeenCalledTimes(1)
    expect(asked(`/lists/${list.id}`)).toBe(0)
  })

  it('does not send needs while it reads the pantry', async () => {
    const slow = held()
    const { grotti } = await build({
      sync: async () => {
        await slow.promise

        return { ok: true }
      },
    })
    await givenList()
    const refreshed = grotti.link.refresh()
    const ticked = grotti.tick()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asked('/needs')).toBe(0)

    slow.settle()
    await Promise.all([refreshed, ticked])
    expect(asked('/needs')).toBe(1)
  })

  it('logs what Grotti refused, without any token', async () => {
    const { grotti } = await build({
      sync: async () => ({ ok: false, why: 'refused', status: 403, code: 'not_allowed' }),
    })
    await grotti.tick()

    expect(logged).toEqual([
      { trouble: { status: 403, code: 'not_allowed' }, doing: 'reading the pantry in Grotti' },
    ])
  })
})

describe('every minute', () => {
  it('reads the lists that something was added to, so that nobody has to open them', async () => {
    const { grotti } = await build()
    const list = await givenList()
    await handle.db.update(grottiList).set({ read_at: NOW.toISOString() })
    server.fake.addList('Unread')
    await givens(handle.db).thing('Candles', {
      need_more_at: NOW.toISOString(),
      need_more_list_id: list.id,
      need_more_item_id: 'cleared',
    })
    await grotti.tick()

    expect((await handle.db.select().from(pantryItem)).find(({ name }) => name === 'Candles')).toMatchObject({
      need_more_at: null,
      need_more_item_id: null,
    })
  })

  it('moves the pantry again when Grotti was put back to an older copy', async () => {
    const move = vi.fn<MovePantry>(moved)
    const { grotti } = await build({
      move,
      sync: async () => {
        await handle.db.update(grottiSetting).set({ moved_at: null })

        return { ok: true, has_to_move_again: true }
      },
    })
    await grotti.tick()

    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))
    expect(await grotti.link.working()).toBeDefined()
  })
})

describe('telling the admins that it has stopped', () => {
  const givenAdmin = async (name: string) => {
    const id = await givens(handle.db).person(name)
    await handle.db.insert(accountRole).values({ account_id: id, role: 'admin' })

    return id
  }

  it('goes on to the next admin when one could not be told, and never fails', async () => {
    const admins = [await givenAdmin('Salt'), await givenAdmin('Saffron')]
    const notify = vi.fn<Notifier>(async () => undefined).mockRejectedValueOnce(new Error('disk full'))
    const { grotti } = await build({}, { trouble: 'stopped' }, notify)

    await expect(grotti.tick()).resolves.toBeUndefined()

    expect(notify.mock.calls.map(([account_id]) => account_id).toSorted()).toEqual(admins.toSorted())
    expect(logged.map(({ doing }) => doing)).toEqual(['telling an admin about Grotti'])
  })

  it('does not hold up what else is asked of Grotti while a push service is slow', async () => {
    await givenAdmin('Salt')
    const slow = held()
    const notify = vi.fn<Notifier>(() => slow.promise)
    const { grotti, sync } = await build({}, { trouble: 'stopped' }, notify)
    const ticked = grotti.tick()
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    sync.mockClear()

    await grotti.link.refresh()
    expect(sync).toHaveBeenCalledTimes(1)

    slow.settle()
    await ticked
  })

  it('tells nobody after closing, and does not take it as told', async () => {
    await givenAdmin('Salt')
    const notify = vi.fn<Notifier>(async () => undefined)
    const { grotti } = await build({}, { trouble: 'stopped' }, notify)
    await grotti.close()
    await grotti.tick()

    expect(notify).not.toHaveBeenCalled()
    expect((await grottiSettingFor(handle.db))?.trouble_told_at).toBeNull()
  })

  it('waits with closing for what is being told, but not for ever', async () => {
    await givenAdmin('Salt')
    const slow = held()
    const notify = vi.fn<Notifier>(() => slow.promise)
    const { grotti } = await build({}, { trouble: 'stopped' }, notify)
    const ticked = grotti.tick()
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))

    vi.useFakeTimers()
    let closed = 0
    const closing = () => grotti.close().then(() => (closed += 1))
    const first = closing()
    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS - 1)
    expect(closed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await first
    expect(closed).toBe(1)

    const second = closing()
    await vi.advanceTimersByTimeAsync(1)
    expect(closed).toBe(1)
    slow.settle()
    await Promise.all([second, ticked])
    expect(closed).toBe(2)
  })
})

describe('when Grotti was unreachable already', () => {
  it('waits only a moment, for the pantry and for a list', async () => {
    const slow = held()
    const { grotti } = await build(
      {
        sync: async () => {
          await slow.promise

          return { ok: true }
        },
      },
      { trouble: 'unreachable' },
    )
    vi.useFakeTimers()
    let done = 0
    const counting = (work: Promise<unknown>) => work.then(() => (done += 1))
    const refreshed = counting(grotti.link.refresh())
    await vi.advanceTimersByTimeAsync(0)
    const waiting = [refreshed, counting(grotti.keepAndRead('list-1')), counting(grotti.read('list-1'))]
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(TROUBLED_WAIT_MS - 1)
    expect(done).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(3)

    slow.settle()
    await Promise.all(waiting)
  })
})

describe('sending needs soon', () => {
  it('waits until it has been quiet for a while', async () => {
    const { grotti } = await build()
    await givenList()
    vi.useFakeTimers()

    grotti.soon()
    await vi.advanceTimersByTimeAsync(SOON_MS - 1)
    grotti.soon()
    await vi.advanceTimersByTimeAsync(SOON_MS - 1)
    expect(asked('/needs')).toBe(0)

    await vi.advanceTimersByTimeAsync(1)
    vi.useRealTimers()
    await vi.waitFor(() => expect(asked('/needs')).toBe(1))
  })

  it('sends nothing after closing', async () => {
    const { grotti } = await build()
    await givenList()
    vi.useFakeTimers()
    grotti.soon()
    await grotti.close()
    grotti.soon()
    await vi.advanceTimersByTimeAsync(SOON_MS * 2)

    expect(server.requests).toEqual([])
  })
})

describe('the list of a burn', () => {
  it('sends the needs first and then reads the list', async () => {
    const { grotti } = await build()
    const list = await givenList()
    await grotti.keepAndRead(list.id)

    expect(server.requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
      `PUT /api/lists/${list.id}/needs`,
      `GET /api/lists/${list.id}`,
    ])
  })

  it('does not wait longer than a page should', async () => {
    const slow = held()
    const { grotti } = await build({
      sync: async () => {
        await slow.promise

        return { ok: true }
      },
    })
    vi.useFakeTimers()
    const ticked = grotti.tick()
    await vi.advanceTimersByTimeAsync(0)
    const reading = grotti.keepAndRead('list-1')
    await vi.advanceTimersByTimeAsync(LIST_WAIT_MS)
    await expect(reading).resolves.toBe(false)

    slow.settle()
    await ticked
  })
})

describe('moving the pantry', () => {
  it('runs one at a time in the background, and tells how far it has come', async () => {
    const slow = held()
    const move = vi.fn<MovePantry>(async (deps) => {
      deps.report(3, 10)
      await slow.promise

      return await moved(deps)
    })
    const { grotti } = await build({ move }, NOT_MOVED)

    expect(await Promise.all([grotti.startMove(), grotti.startMove()])).toEqual([true, true])
    await vi.waitFor(() => expect(grotti.moving()).toEqual({ done: 3, total: 10, running: true }))
    expect(move).toHaveBeenCalledTimes(1)
    expect(move.mock.calls[0]?.[0].at.household_id).toBe('house')

    slow.settle()
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))
    expect(await grotti.link.working()).toBeDefined()
    expect(await grotti.startMove()).toBe(false)

    await grotti.close()
    expect(move).toHaveBeenCalledTimes(1)
  })

  it('starts anew when Grotti is connected again meanwhile', async () => {
    const slow = held()
    const move = vi.fn<MovePantry>(moved).mockImplementationOnce(async () => {
      await slow.promise

      return { ok: false, problem: 'Grotti was connected again.' }
    })
    const { grotti } = await build({ move }, NOT_MOVED)
    await grotti.startMove()
    await vi.waitFor(() => expect(move).toHaveBeenCalledTimes(1))
    await handle.db.update(grottiSetting).set({ connection_id: 'second', household_id: 'other' })
    expect(await grotti.startMove()).toBe(true)

    slow.settle()
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))
    expect(move.mock.calls.map(([{ at }]) => at.household_id)).toEqual(['house', 'other'])
    expect(await grottiSettingFor(handle.db)).toMatchObject({
      move_problem: null,
      moved_at: NOW.toISOString(),
    })
  })

  it('keeps what went wrong, and can be started again', async () => {
    const move = vi
      .fn<MovePantry>(moved)
      .mockResolvedValueOnce({ ok: false, problem: 'Grotti did not answer.' })
    const { grotti } = await build({ move }, NOT_MOVED)
    await grotti.startMove()
    await vi.waitFor(async () =>
      expect((await grottiSettingFor(handle.db))?.move_problem).toBe('Grotti did not answer.'),
    )
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))

    expect(await grotti.startMove()).toBe(true)
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))
    expect(await grottiSettingFor(handle.db)).toMatchObject({
      move_problem: null,
      moved_at: NOW.toISOString(),
    })
  })

  it('says that something went wrong when it throws', async () => {
    const { grotti } = await build(
      {
        move: async () => {
          throw new Error('disk full')
        },
      },
      NOT_MOVED,
    )
    await grotti.startMove()
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))

    expect((await grottiSettingFor(handle.db))?.move_problem).toMatch(/Something went wrong/u)
    expect(logged).toHaveLength(1)
  })

  it('goes on by itself with a move that was cut off', async () => {
    const answers = [{ ok: false as const, problem: 'Grotti did not answer.' }]
    const { grotti } = await build(
      { move: async (moving) => answers.pop() ?? (await moved(moving)) },
      NOT_MOVED,
    )
    await grotti.tick()
    await vi.waitFor(() => expect(grotti.moving().running).toBe(false))
    expect((await grottiSettingFor(handle.db))?.move_problem).toBe('Grotti did not answer.')
    expect(logged).toEqual([{ trouble: {}, doing: 'the pantry is not moved to Grotti yet' }])

    await grotti.tick()

    await vi.waitFor(async () => expect((await grottiSettingFor(handle.db))?.moved_at).not.toBeNull())
  })

  it('does not go on when the connection has stopped', async () => {
    const { grotti } = await build({}, { ...NOT_MOVED, trouble: 'stopped' })
    await grotti.tick()

    expect(grotti.moving().running).toBe(false)
    expect((await grottiSettingFor(handle.db))?.moved_at).toBeNull()
  })

  it('has nothing to move to before a household is chosen', async () => {
    const { grotti } = await build({}, { ...NOT_MOVED, household_id: null })

    expect(await grotti.startMove()).toBe(false)
  })
})
