import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'

import type { Database } from '../db/index.ts'
import type { Answer, Ask, Asking, Refusal } from './api.ts'
import type { GrottiHttp } from './http.ts'
import type { GrottiTokens } from './oauth.ts'
import type { GrottiSetting } from './setting.ts'

import { grottiSetting, INSTALLATION_ID } from '../db/schema.ts'
import { meAnswer } from './answers.ts'
import { refresh } from './oauth.ts'
import { grottiSettingFor, hasNeededRights } from './setting.ts'

const RENEW_BEFORE_MS = 60_000

const STOPPED: Refusal = { ok: false, why: 'stopped' }

const UNREACHABLE: Refusal = { ok: false, why: 'unreachable' }

const refusalAnswer = z.object({ error: z.string() })

const isGood = (status: number): boolean => status >= 200 && status < 300

export const askWith =
  (http: GrottiHttp, { address, access_token }: { address: string; access_token: string }): Ask =>
  async ({ method, path, body }: Asking): Promise<Answer<unknown>> => {
    const reply = await http({
      method,
      url: `${address}${path}`,
      headers: {
        authorization: `Bearer ${access_token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    if (reply === undefined || reply.body === undefined) return UNREACHABLE
    if (isGood(reply.status)) return { ok: true, value: reply.body }
    if (reply.status >= 500 || reply.status === 429) return UNREACHABLE

    const refused = refusalAnswer.safeParse(reply.body)

    return refused.success
      ? { ok: false, why: 'refused', status: reply.status, code: refused.data.error }
      : UNREACHABLE
  }

const isForbidden = (answer: Answer<unknown>): boolean =>
  !answer.ok && answer.why === 'refused' && answer.status === 403

const isTooOld = (answer: Answer<unknown>): boolean =>
  !answer.ok && answer.why === 'refused' && answer.status === 401

export const createGrottiAsk = ({
  db,
  http,
  now,
}: {
  db: Database
  http: GrottiHttp
  now: () => Date
}): Ask => {
  let renewing: Promise<unknown> = Promise.resolve()

  const still = ({ connection_id }: GrottiSetting) =>
    and(eq(grottiSetting.id, INSTALLATION_ID), eq(grottiSetting.connection_id, connection_id))

  const noteStopped = (setting: GrottiSetting) =>
    db.update(grottiSetting).set({ trouble: 'stopped' }).where(still(setting))

  const noteHowItWent = async (setting: GrottiSetting, answer: Answer<unknown>) => {
    if (!answer.ok && answer.why === 'unreachable') {
      await db
        .update(grottiSetting)
        .set({ trouble: 'unreachable' })
        .where(and(still(setting), isNull(grottiSetting.trouble)))
      return
    }

    await db
      .update(grottiSetting)
      .set({ trouble: null })
      .where(and(still(setting), eq(grottiSetting.trouble, 'unreachable')))
  }

  const saveTokens = async (setting: GrottiSetting, tokens: GrottiTokens) => {
    try {
      const [saved] = await db.update(grottiSetting).set(tokens).where(still(setting)).returning()

      return saved
    } catch {
      throw new Error('the new tokens from Grotti could not be saved')
    }
  }

  const renew = async (outdated: string): Promise<Answer<GrottiSetting>> => {
    const setting = await grottiSettingFor(db)
    if (setting === undefined || setting.trouble === 'stopped') return STOPPED
    if (setting.access_token !== outdated) return { ok: true, value: setting }

    const answer = await refresh({ http, now }, setting)
    if (!answer.ok) {
      if (answer.why === 'stopped') await noteStopped(setting)
      else await noteHowItWent(setting, UNREACHABLE)

      return answer
    }

    const saved = await saveTokens(setting, answer.value)

    return saved === undefined ? STOPPED : { ok: true, value: saved }
  }

  const renewed = (outdated: string): Promise<Answer<GrottiSetting>> => {
    const mine = renewing.then(() => renew(outdated))
    renewing = mine.catch(() => undefined)

    return mine
  }

  const hasLostRights = async (setting: GrottiSetting): Promise<boolean> => {
    const told = await askWith(http, setting)({ method: 'GET', path: '/api/me' })
    const me = told.ok ? meAnswer.safeParse(told.value) : undefined

    return me?.success === true && !hasNeededRights(me.data)
  }

  const noted = async (setting: GrottiSetting, answer: Answer<unknown>): Promise<Answer<unknown>> => {
    if (isForbidden(answer) && (await hasLostRights(setting))) {
      await noteStopped(setting)

      return STOPPED
    }
    await noteHowItWent(setting, answer)

    return answer
  }

  const isRunningOut = ({ expires_at }: GrottiSetting): boolean =>
    Date.parse(expires_at) - now().getTime() <= RENEW_BEFORE_MS

  return async (asking) => {
    const held = await grottiSettingFor(db)
    if (held === undefined || held.trouble === 'stopped') return STOPPED

    const ready: Answer<GrottiSetting> = isRunningOut(held)
      ? await renewed(held.access_token)
      : { ok: true, value: held }
    if (!ready.ok) return ready

    const first = await askWith(http, ready.value)(asking)
    if (!isTooOld(first)) return await noted(ready.value, first)

    const again = await renewed(ready.value.access_token)
    if (!again.ok) return again

    return await noted(again.value, await askWith(http, again.value)(asking))
  }
}
