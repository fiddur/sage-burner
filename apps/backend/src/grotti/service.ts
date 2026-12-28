import { and, eq, isNull } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { Notifier } from '../push/notify.ts'
import type { GrottiThing } from './answers.ts'
import type { Ask, GrottiApi, Refusal } from './api.ts'
import type { GrottiHttp } from './http.ts'
import type { GrottiAtWork, GrottiLink } from './setting.ts'

import { grottiSetting, INSTALLATION_ID } from '../db/schema.ts'
import { notifyAdmins } from '../push/notify.ts'
import { createGrottiApi } from './api.ts'
import { createGrottiAsk } from './ask.ts'
import { isGone, keepLists, listsToRead, readList } from './lists.ts'
import { grottiSettingFor, keepsPantry } from './setting.ts'
import { tellOfTrouble } from './telling.ts'

export const REFRESH_WAIT_MS = 3000
export const LIST_WAIT_MS = 4000
export const TROUBLED_WAIT_MS = 500
export const SOON_MS = 1500
export const CLOSE_WAIT_MS = 5000

const WENT_WRONG = 'Something went wrong here while the pantry was being moved. Try again.'

export type SyncPantry = (deps: {
  db: Database
  now: () => Date
  at: GrottiAtWork
}) => Promise<Refusal | { ok: true; has_to_move_again?: boolean }>

export type MovePantry = (deps: {
  db: Database
  now: () => Date
  at: GrottiAtWork
  report: (done: number, total: number) => void
}) => Promise<{ ok: true } | { ok: false; problem: string }>

export type ApplyThings = (db: Database, things: readonly GrottiThing[], now: () => Date) => void

export interface PantryCopy {
  sync: SyncPantry
  move: MovePantry
  apply: ApplyThings
}

export interface GrottiDeps {
  db: Database
  http: GrottiHttp
  now: () => Date
  log: (trouble: Record<string, unknown>, doing: string) => void
  pantry: PantryCopy
  notify: Notifier
}

export interface Moving {
  done: number
  total: number
  running: boolean
}

export interface Grotti {
  link: GrottiLink
  api: GrottiApi
  tick: () => Promise<void>
  soon: () => void
  keepAndRead: (list_id: string) => Promise<boolean>
  read: (list_id: string) => Promise<void>
  learn: (things: readonly GrottiThing[]) => void
  moving: () => Moving
  startMove: () => Promise<boolean>
  close: () => Promise<void>
}

export const within = async <T>(work: Promise<T>, ms: number): Promise<T | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const enough = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms)
    timer.unref()
  })

  const first = await Promise.race([work, enough])
  clearTimeout(timer)

  return first
}

const createQueue = (failed: (failure: unknown) => void) => {
  let tail: Promise<void> = Promise.resolve()
  const waiting = new Map<string, Promise<void>>()

  const add = (work: () => Promise<void>): Promise<void> => {
    tail = tail.then(work).catch(failed)

    return tail
  }

  const once = (what: string, work: () => Promise<void>): Promise<void> => {
    const there = waiting.get(what)
    if (there !== undefined) return there

    const mine = add(async () => {
      waiting.delete(what)
      await work()
    })
    waiting.set(what, mine)

    return mine
  }

  return { add, once, drain: () => tail }
}

export const createGrotti = ({ db, http, now, log, pantry, notify }: GrottiDeps): Grotti => {
  const connected = createGrottiAsk({ db, http, now })
  let closed = false
  const ask: Ask = async (asking) => (closed ? { ok: false, why: 'unreachable' } : await connected(asking))
  const api = createGrottiApi(ask)

  const queue = createQueue((failure) => {
    log({ err: failure }, 'keeping up with Grotti')
  })

  let syncing: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let progress: Moving = { done: 0, total: 0, running: false }
  let moving_for: string | undefined
  let telling: Promise<void> = Promise.resolve()

  const working = async (): Promise<GrottiAtWork | undefined> => {
    const setting = await grottiSettingFor(db)

    return setting === undefined || setting.moved_at === null || setting.household_id === null
      ? undefined
      : { api, household_id: setting.household_id }
  }

  const whenWorking = (work: (at: GrottiAtWork) => Promise<void>) => async () => {
    const at = closed ? undefined : await working()
    if (at !== undefined) await work(at)
  }

  const refused = (refusal: Refusal, doing: string) => {
    if (refusal.why === 'refused') log({ status: refusal.status, code: refusal.code }, doing)
  }

  const readPantry = async (at: GrottiAtWork) => {
    const told = await pantry.sync({ db, now, at })
    if (!told.ok) refused(told, 'reading the pantry in Grotti')
    else if (told.has_to_move_again === true) await startMove()
  }

  const hasReadPantry = async (): Promise<boolean> => ((await grottiSettingFor(db))?.seen ?? 0) > 0

  const oncePantryIsRead = (work: (at: GrottiAtWork) => Promise<void>) =>
    whenWorking(async (at) => {
      if (!(await hasReadPantry())) await readPantry(at)
      if (await hasReadPantry()) await work(at)
    })

  const sync = (): Promise<void> => {
    syncing ??= queue.add(whenWorking(readPantry)).finally(() => {
      syncing = undefined
    })

    return syncing
  }

  const keep = () =>
    queue.once(
      'keep',
      oncePantryIsRead(async () => {
        for (const refusal of await keepLists({ db, now, api })) {
          refused(refusal, 'keeping the shopping lists in Grotti')
        }
      }),
    )

  const waitOf = async (usual: number): Promise<number> =>
    (await grottiSettingFor(db))?.trouble === 'unreachable' ? TROUBLED_WAIT_MS : usual

  const isDoneWithin = async (work: Promise<unknown>, usual: number): Promise<boolean> =>
    (await within(
      work.then(() => true),
      await waitOf(usual),
    )) === true

  const readLists = async () => {
    for (const list_id of await listsToRead({ db, now, api })) {
      if ((await grottiSettingFor(db))?.trouble !== null) return
      await readOne(list_id)
    }
  }

  const readOne = (list_id: string) =>
    queue.once(
      `read ${list_id}`,
      oncePantryIsRead(async () => {
        const told = await readList({ db, now, api }, list_id)
        if (!told.ok && !isGone(told)) refused(told, 'reading a shopping list in Grotti')
      }),
    )

  const soon = () => {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      void keep()
    }, SOON_MS)
    timer.unref()
  }

  const move = async (household_id: string, connection_id: string) => {
    const result = await pantry
      .move({
        db,
        now,
        at: { api, household_id },
        report: (done, total) => {
          progress = { done, total, running: true }
        },
      })
      .catch((failure: unknown) => {
        log({ err: failure }, 'moving the pantry to Grotti')

        return { ok: false as const, problem: WENT_WRONG }
      })

    if (result.ok) return soon()
    if (result.problem !== WENT_WRONG) log({}, 'the pantry is not moved to Grotti yet')

    await db
      .update(grottiSetting)
      .set({ move_problem: result.problem })
      .where(
        and(
          eq(grottiSetting.id, INSTALLATION_ID),
          eq(grottiSetting.connection_id, connection_id),
          isNull(grottiSetting.moved_at),
        ),
      )
  }

  const startMove = async (): Promise<boolean> => {
    const setting = await grottiSettingFor(db)
    if (setting === undefined || setting.household_id === null || setting.moved_at !== null) return false
    const { household_id, connection_id } = setting
    if (moving_for === connection_id) return true

    moving_for = connection_id
    progress = { done: 0, total: 0, running: true }
    void queue
      .add(async () => {
        const latest = await grottiSettingFor(db)
        if (latest?.connection_id !== connection_id || keepsPantry(latest)) return

        await db
          .update(grottiSetting)
          .set({ move_problem: null })
          .where(eq(grottiSetting.id, INSTALLATION_ID))
        await move(household_id, connection_id)
      })
      .finally(() => {
        if (moving_for !== connection_id) return
        moving_for = undefined
        progress = { ...progress, running: false }
      })

    return true
  }

  const goOnMoving = async () => {
    const setting = await grottiSettingFor(db)
    if (setting !== undefined && setting.trouble !== 'stopped') await startMove()
  }

  const notifyOrLog: Notifier = async (account_id, told) => {
    try {
      await notify(account_id, told)
    } catch (failure) {
      log({ err: failure }, 'telling an admin about Grotti')
    }
  }

  const tellAdmins = async () => {
    if (closed) return

    await tellOfTrouble({
      db,
      now,
      tell: async (told) => {
        await notifyAdmins(db, notifyOrLog, told)
      },
    })
  }

  return {
    link: {
      working,
      refresh: async () => {
        try {
          return (await working()) === undefined || (await isDoneWithin(sync(), REFRESH_WAIT_MS))
        } catch (failure) {
          log({ err: failure }, 'reading the pantry in Grotti')

          return false
        }
      },
    },
    api,
    tick: async () => {
      await goOnMoving()
      await sync()
      await readLists()
      await keep()
      telling = tellAdmins()
      await telling
    },
    soon,
    keepAndRead: async (list_id) => await isDoneWithin(Promise.all([keep(), readOne(list_id)]), LIST_WAIT_MS),
    read: async (list_id) => {
      await isDoneWithin(readOne(list_id), LIST_WAIT_MS)
    },
    learn: (things) => {
      pantry.apply(db, things, now)
    },
    moving: () => progress,
    startMove,
    close: async () => {
      closed = true
      clearTimeout(timer)
      await within(Promise.allSettled([queue.drain(), telling]), CLOSE_WAIT_MS)
    },
  }
}
