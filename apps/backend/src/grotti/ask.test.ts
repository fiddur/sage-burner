import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'

import type { DbHandle } from '../db/index.ts'
import type { GrottiHttp } from './http.ts'

import { createDb, runMigrations } from '../db/index.ts'
import { grottiSetting, INSTALLATION_ID } from '../db/schema.ts'
import { createGrottiAsk } from './ask.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { createFakeGrottiHttp, GROTTI_ADDRESS } from './http.testing.ts'
import { grottiSettingFor } from './setting.ts'

const NOW = new Date('2026-09-18T12:00:00.000Z')
const LATER = '2026-09-18T13:00:00.000Z'
const ME = { method: 'GET', path: '/api/me' } as const

let handle: DbHandle | undefined

afterEach(() => {
  handle?.close()
  handle = undefined
})

const COUNTING = { method: 'PUT', path: '/api/things/none/stock' } as const

const build = async (
  over: Partial<typeof grottiSetting.$inferInsert> = {},
  wrap = (http: GrottiHttp) => http,
  fake = createFakeGrotti(),
) => {
  handle = createDb({ url: ':memory:' })
  runMigrations(handle)
  const { db } = handle
  const server = createFakeGrottiHttp(fake)
  await db.insert(grottiSetting).values({
    id: INSTALLATION_ID,
    address: GROTTI_ADDRESS,
    client_id: 'app_1',
    redirect_uri: 'https://burn.example/api/admin/grotti/callback',
    connection_id: 'first',
    ...server.issue(),
    expires_at: LATER,
    connected_at: NOW.toISOString(),
    ...over,
  })

  return {
    db,
    server,
    ask: createGrottiAsk({ db, http: wrap(server.http), now: () => NOW }),
    setting: async () => {
      const found = await grottiSettingFor(db)
      if (found === undefined) throw new Error('there is no connection')

      return found
    },
  }
}

describe('when somebody has taken a right away in Grotti', () => {
  const forbidding =
    (http: GrottiHttp): GrottiHttp =>
    async (request) =>
      request.method === 'PUT' ? { status: 403, body: { error: 'not_allowed' } } : await http(request)

  it('has stopped when it was one that is needed', async () => {
    const { ask, setting } = await build(
      {},
      forbidding,
      createFakeGrotti({ rights: ['lists:write', 'people:act'] }),
    )

    expect(await ask(COUNTING)).toEqual({ ok: false, why: 'stopped' })
    expect((await setting()).trouble).toBe('stopped')
  })

  it('is only refused when every right is there', async () => {
    const { ask, setting } = await build({}, forbidding)

    expect(await ask(COUNTING)).toMatchObject({ ok: false, why: 'refused', status: 403 })
    expect((await setting()).trouble).toBeNull()
  })
})

describe('asking with the tokens that are saved', () => {
  it('asks once and renews nothing while the token is good', async () => {
    const { ask, server } = await build()

    expect(await ask(ME)).toMatchObject({ ok: true, value: { name: 'Organiser' } })
    expect(server.requests).toHaveLength(1)
  })

  it('passes on what Grotti refuses', async () => {
    const { ask } = await build()

    expect(await ask({ method: 'GET', path: '/api/lists/nowhere' })).toEqual({
      ok: false,
      why: 'refused',
      status: 404,
      code: 'not_found',
    })
  })

  it('asks nobody when nothing is connected', async () => {
    const { ask, db, server } = await build()
    await db.delete(grottiSetting)

    expect(await ask(ME)).toEqual({ ok: false, why: 'stopped' })
    expect(server.requests).toEqual([])
  })

  it.each([
    [404, undefined],
    [200, undefined],
    [500, { error: 'failed' }],
    [429, { error: 'too_many' }],
  ])('takes %i with %j for no answer', async (status, body) => {
    const { ask, setting } = await build({}, () => async () => ({ status, body }))

    expect(await ask(ME)).toEqual({ ok: false, why: 'unreachable' })
    expect((await setting()).trouble).toBe('unreachable')
  })
})

describe('renewing', () => {
  it('renews a token that is about to run out, and saves the new ones', async () => {
    const { ask, setting, server } = await build({ expires_at: '2026-09-18T12:00:30.000Z' })

    expect(await ask(ME)).toMatchObject({ ok: true })
    expect(await setting()).toMatchObject({
      access_token: 'access-2',
      refresh_token: 'refresh-2',
      expires_at: LATER,
    })
    expect(server.requests.at(-1)?.headers.authorization).toBe('Bearer access-2')
  })

  it('saves the new tokens before it uses them', async () => {
    const saved: (string | undefined)[] = []
    const { ask } = await build({ expires_at: NOW.toISOString() }, (http) => async (request) => {
      if (request.url.endsWith('/api/me') && handle !== undefined) {
        saved.push((await grottiSettingFor(handle.db))?.refresh_token)
      }

      return await http(request)
    })
    await ask(ME)

    expect(saved).toEqual(['refresh-2'])
  })

  it('renews on a 401 and asks once more', async () => {
    const { ask, server } = await build()
    server.outdate()

    expect(await ask(ME)).toMatchObject({ ok: true })
    expect(server.renewals()).toBe(1)
  })

  it('renews once for two who ask at the same time', async () => {
    const { ask, server } = await build()
    server.outdate()

    const answers = await Promise.all([ask(ME), ask(ME)])

    expect(answers.map(({ ok }) => ok)).toEqual([true, true])
    expect(server.renewals()).toBe(1)
  })

  it('stops when Grotti no longer takes the token, and then asks nothing more', async () => {
    const { ask, setting, server } = await build()
    server.end()

    expect(await ask(ME)).toEqual({ ok: false, why: 'stopped' })
    expect((await setting()).trouble).toBe('stopped')

    const asked = server.requests.length
    expect(await ask(ME)).toEqual({ ok: false, why: 'stopped' })
    expect(server.requests).toHaveLength(asked)
  })

  it('keeps the tokens when nobody answers', async () => {
    const { ask, setting, server } = await build({ expires_at: NOW.toISOString() })
    server.goesDown(true)

    expect(await ask(ME)).toEqual({ ok: false, why: 'unreachable' })
    expect(await setting()).toMatchObject({ refresh_token: 'refresh-1', trouble: 'unreachable' })

    server.goesDown(false)
    expect(await ask(ME)).toMatchObject({ ok: true })
    expect(await setting()).toMatchObject({ refresh_token: 'refresh-2', trouble: null })
  })

  it('leaves a connection alone that took the place of the one it renewed', async () => {
    const { ask, setting } = await build({ expires_at: NOW.toISOString() }, (http) => async (request) => {
      if (request.url.endsWith('/oauth/token')) {
        await handle?.db
          .update(grottiSetting)
          .set({ connection_id: 'second', refresh_token: 'theirs' })
          .where(eq(grottiSetting.id, INSTALLATION_ID))
      }

      return await http(request)
    })

    expect(await ask(ME)).toEqual({ ok: false, why: 'stopped' })
    expect(await setting()).toMatchObject({ connection_id: 'second', refresh_token: 'theirs', trouble: null })
  })

  it('does not bring back a connection that was taken away meanwhile', async () => {
    const { ask, db } = await build({ expires_at: NOW.toISOString() }, (http) => async (request) => {
      await handle?.db.delete(grottiSetting)

      return await http(request)
    })

    expect(await ask(ME)).toEqual({ ok: false, why: 'stopped' })
    expect(await grottiSettingFor(db)).toBeUndefined()
  })

  it('does not say any token when they cannot be saved', async () => {
    const { ask, server } = await build({ expires_at: NOW.toISOString() }, (http) => async (request) => {
      const reply = await http(request)
      handle?.client.exec('ALTER TABLE grotti_setting RENAME TO gone')

      return reply
    })

    const failure = await ask(ME).then(
      () => undefined,
      (thrown: unknown) => thrown,
    )

    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain('refresh-')
    expect(server.renewals()).toBe(1)
  })
})
