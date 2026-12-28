import type { AccountRole } from '@sage-burner/shared'
import type { InjectOptions } from 'fastify'

import { randomUUID } from 'node:crypto'

import { createApp } from '../app.ts'
import { createSessions } from '../auth/session.ts'
import { SESSION_COOKIE } from '../auth/viewer.ts'
import { createConfig } from '../config.ts'
import { createDb, runMigrations } from '../db/index.ts'
import { account, accountRole } from '../db/schema.ts'
import { givens } from '../grotti/burn.testing.ts'
import { createFakeGrottiHttp } from '../grotti/http.testing.ts'

const SECRET = 's'.repeat(40)

export const START = new Date('2026-09-18T12:00:00.000Z')

export const buildWithGrotti = async (server = createFakeGrottiHttp()) => {
  const handle = createDb({ url: ':memory:' })
  runMigrations(handle)
  const { db } = handle
  const lines: string[] = []
  let clock = START

  const app = await createApp({
    db,
    config: createConfig({
      LOG_LEVEL: 'info',
      SESSION_SECRET: SECRET,
      PUBLIC_ORIGIN: 'https://burn.example',
    }),
    now: () => clock,
    grotti: server.http,
    logStream: { write: (chunk) => void lines.push(chunk) },
  })

  const someone = async (roles: AccountRole[], name: string | null = 'Kim') => {
    const id = randomUUID()
    await db.insert(account).values({ id, email: `${id}@example.org`, name, created_at: START.toISOString() })
    for (const role of roles) await db.insert(accountRole).values({ account_id: id, role })
    const sessions = createSessions({ secret: SECRET, now: () => new Date(), ttlSeconds: 3600 })

    return { id, cookie: `${SESSION_COOKIE}=${sessions.issue(id)}` }
  }

  const call = (
    { method, path }: { method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'; path: string },
    cookie?: string,
    payload?: InjectOptions['payload'],
  ) =>
    app.inject({
      method,
      url: path,
      ...(cookie === undefined ? {} : { headers: { cookie } }),
      ...(payload === undefined ? {} : { payload }),
    })

  return {
    app,
    db,
    client: handle.client,
    server,
    fake: server.fake,
    lines,
    someone,
    call,
    given: givens(db),
    later: (ms: number) => {
      clock = new Date(clock.getTime() + ms)
    },
    close: async () => {
      await app.close()
      handle.close()
    },
  }
}

export type WithGrotti = Awaited<ReturnType<typeof buildWithGrotti>>
