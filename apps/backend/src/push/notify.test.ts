import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DbHandle } from '../db/index.ts'
import type { EmailChannel, Told } from './notify.ts'
import type { PushDeps } from './push.ts'

import { createDb, runMigrations } from '../db/index.ts'
import {
  account,
  accountRole,
  attendance,
  event,
  installation,
  INSTALLATION_ID,
  notification,
  notificationSetting,
} from '../db/schema.ts'
import { createEmailQueue } from '../mail/queue.ts'
import { notifyAdmins, recordAndPush, switchedOn, tellAttendees, wants } from './notify.ts'
import { rememberSubscription } from './push.ts'

const NOW = '2026-08-03T00:00:00.000Z'
const BURN = '9f1c2f2a-6f1a-4a2e-9c6d-2f0a1b3c4d5e'

let handle: DbHandle | undefined

afterEach(() => {
  handle?.close()
  handle = undefined
})

const db = () => {
  const found = handle?.db
  if (found === undefined) throw new Error('build() first')

  return found
}

const NOW_AT = () => new Date(NOW)

const build = (): PushDeps => {
  handle = createDb({ url: ':memory:' })
  runMigrations(handle)

  return {
    db: handle.db,
    deliver: () => Promise.resolve('sent'),
    now: NOW_AT,
    mintKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
  }
}

const givenAsking = async (): Promise<string> => {
  const id = randomUUID()
  await db()
    .insert(account)
    .values({ id, email: `${id}@example.org`, password_hash: null, created_at: NOW })
  await db()
    .insert(notificationSetting)
    .values({ account_id: id, category: 'dream_offered', enabled: true, email: true })

  return id
}

const givenAttendee = async (): Promise<string> => {
  const id = await givenAsking()
  await db().insert(attendance).values({ id: randomUUID(), event_id: BURN, account_id: id, joined_at: NOW })

  return id
}

const givenBurn = async () => {
  await db().insert(event).values({
    id: BURN,
    name: 'Summer burn',
    slug: 'summer-burn',
    start_date: '2026-08-01',
    end_date: '2026-08-05',
    member_cap: 42,
    created_at: NOW,
  })
}

const TOLD: Told = { category: 'dream_offered', body: 'Ada offered a dream', link: '/dreams' }

const givenSilent = async (): Promise<string> => {
  const id = randomUUID()
  await db()
    .insert(account)
    .values({ id, email: `${id}@example.org`, password_hash: null, created_at: NOW })

  return id
}

describe('what an account that has said nothing is due', () => {
  it('emails news about their own application, an applicant having no browser here yet', async () => {
    build()

    expect(await wants(db(), await givenSilent(), 'application_news')).toEqual({ bell: true, email: true })
  })

  it('emails nothing else, the column staying off until somebody asks', async () => {
    build()
    const accountId = await givenSilent()

    expect((await switchedOn(db(), accountId)).email).toEqual(['application_news'])
  })

  it('takes a stored no over the default, so switching it off switches it off', async () => {
    build()
    const accountId = await givenSilent()
    await db()
      .insert(notificationSetting)
      .values({ account_id: accountId, category: 'application_news', enabled: true, email: false })

    expect((await wants(db(), accountId, 'application_news')).email).toBe(false)
  })

  it('leaves it out of the list it answers once it is stored off', async () => {
    build()
    const accountId = await givenSilent()
    await db()
      .insert(notificationSetting)
      .values({ account_id: accountId, category: 'application_news', enabled: true, email: false })

    expect((await switchedOn(db(), accountId)).email).toEqual([])
  })
})

describe('the organisers’ reminder to pay, which no switch reaches', () => {
  it('rings the bell and posts the mail even for somebody who switched both off', async () => {
    build()
    const accountId = await givenSilent()
    await db()
      .insert(notificationSetting)
      .values({ account_id: accountId, category: 'payment_reminder', enabled: false, email: false })

    expect(await wants(db(), accountId, 'payment_reminder')).toEqual({ bell: true, email: true })
  })

  it('still honours a stored off for a category somebody can switch', async () => {
    build()
    const accountId = await givenSilent()
    await db()
      .insert(notificationSetting)
      .values({ account_id: accountId, category: 'payment', enabled: false, email: false })

    expect(await wants(db(), accountId, 'payment')).toEqual({ bell: false, email: false })
  })

  it('is left out of the settings, having no switch to show', async () => {
    build()
    const accountId = await givenSilent()
    const settings = await switchedOn(db(), accountId)

    expect(settings.on).not.toContain('payment_reminder')
    expect(settings.email).not.toContain('payment_reminder')
  })
})

describe('telling everybody coming to a burn', () => {
  it('does not make the request wait on one mail server wait per person', async () => {
    const deps = build()
    await givenBurn()
    for (let made = 0; made < 3; made += 1) await givenAttendee()

    const queue = createEmailQueue(() => undefined)
    const posted: string[] = []
    const byEmail: EmailChannel = async (accountId) => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      posted.push(accountId)
    }

    const told = await tellAttendees(
      deps.db,
      recordAndPush(deps, NOW_AT, () => undefined, { post: byEmail, defer: queue.defer }),
      BURN,
      TOLD,
    )

    expect(told).toBe(3)
    expect(posted).toEqual([])

    await queue.drain()

    expect(posted).toHaveLength(3)
  })

  it('posts them one at a time, so a burn does not dial the relay once per attendee at once', async () => {
    const deps = build()
    await givenBurn()
    for (let made = 0; made < 3; made += 1) await givenAttendee()

    const queue = createEmailQueue(() => undefined)
    let open = 0
    let most = 0
    const byEmail: EmailChannel = async () => {
      open += 1
      most = Math.max(most, open)
      await new Promise((resolve) => setTimeout(resolve, 1))
      open -= 1
    }

    await tellAttendees(
      deps.db,
      recordAndPush(deps, NOW_AT, () => undefined, { post: byEmail, defer: queue.defer }),
      BURN,
      TOLD,
    )
    await queue.drain()

    expect(most).toBe(1)
  })
})

describe('telling the organisers', () => {
  const givenAdmin = async (): Promise<string> => {
    const id = await givenSilent()
    await db().insert(accountRole).values({ account_id: id, role: 'admin' })

    return id
  }

  it('tells every admin', async () => {
    build()
    const first = await givenAdmin()
    const second = await givenAdmin()
    const told: string[] = []

    const count = await notifyAdmins(db(), async (accountId) => told.push(accountId), TOLD)

    expect(count).toBe(2)
    expect(told.toSorted()).toEqual([first, second].toSorted())
  })

  it('writes to every bell while a push service has not answered', async () => {
    const answers: (() => void)[] = []
    const deps: PushDeps = {
      ...build(),
      deliver: () => new Promise((resolve) => answers.push(() => resolve('sent'))),
    }
    await db()
      .insert(installation)
      .values({ id: INSTALLATION_ID, title: 'Sage Burner' })
      .onConflictDoNothing()
    for (const admin of [await givenAdmin(), await givenAdmin(), await givenAdmin()]) {
      await rememberSubscription(deps, admin, {
        endpoint: `https://push.example/${admin}`,
        p256dh: 'p',
        auth: 'a',
      })
    }

    const telling = notifyAdmins(
      db(),
      recordAndPush(deps, NOW_AT, () => undefined),
      { ...TOLD, category: 'grotti_trouble' },
    )
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    expect(await db().select().from(notification)).toHaveLength(3)

    for (const answer of answers) answer()
    expect(await telling).toBe(3)
  })

  it('leaves out an admin named as an exception, so nobody hears about their own click', async () => {
    build()
    const clicked = await givenAdmin()
    const other = await givenAdmin()
    const told: string[] = []

    const count = await notifyAdmins(db(), async (accountId) => told.push(accountId), TOLD, {
      except: [clicked],
    })

    expect(count).toBe(1)
    expect(told).toEqual([other])
  })
})

describe('the email leg beside a bell row', () => {
  it('does not leave the email in flight when the row cannot be written', async () => {
    const unhandled: unknown[] = []
    const watch = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', watch)

    try {
      const deps = build()
      const accountId = await givenAsking()
      const failures: unknown[] = []
      const queue = createEmailQueue((failure) => failures.push(failure))
      const byEmail: EmailChannel = () => Promise.reject(new Error('the database went away'))
      vi.spyOn(deps.db, 'insert').mockImplementation(() => {
        throw new Error('the database went away')
      })

      await expect(
        recordAndPush(deps, NOW_AT, () => undefined, { post: byEmail, defer: queue.defer })(accountId, TOLD),
      ).rejects.toThrow('the database went away')

      await queue.drain()
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(unhandled).toEqual([])
      expect(failures).toHaveLength(1)
    } finally {
      process.off('unhandledRejection', watch)
    }
  })

  it('writes the row and posts, when nothing is broken', async () => {
    const deps = build()
    const accountId = await givenAsking()
    const queue = createEmailQueue(() => undefined)
    const byEmail = vi.fn<EmailChannel>(() => Promise.resolve({ sent: false, reason: 'refused' }))

    await recordAndPush(deps, NOW_AT, () => undefined, { post: byEmail, defer: queue.defer })(accountId, TOLD)
    await queue.drain()

    expect(byEmail).toHaveBeenCalledWith(accountId, { ...TOLD, batch: expect.any(String) })
    const rows = await db().select().from(notification).where(eq(notification.account_id, accountId))
    expect(rows.map((row) => row.body)).toEqual([TOLD.body])
  })
})
