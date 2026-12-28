import type {
  GrottiAuthorizeResponse,
  GrottiBurn,
  GrottiConnection,
  GrottiDisconnectResponse,
  GrottiOutcome,
  GrottiResponse,
  GrottiState,
} from '@sage-burner/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'

import {
  adminGrottiPage,
  apiRoutes,
  burnShoppingListSchema,
  grottiConnectSchema,
  grottiHouseholdChoiceSchema,
} from '@sage-burner/shared'
import { and, asc, eq, gte, isNull } from 'drizzle-orm'

import type { GuardDeps } from '../auth/guards.ts'
import type { Config } from '../config.ts'
import type { Answer } from '../grotti/api.ts'
import type { GrottiHttp } from '../grotti/http.ts'
import type { Grotti } from '../grotti/service.ts'
import type { GrottiSetting } from '../grotti/setting.ts'

import { viewerFor } from '../auth/viewer.ts'
import { account, event, eventShopping, grottiList, grottiSetting, INSTALLATION_ID } from '../db/schema.ts'
import { adoptCopy } from '../grotti/adopting.ts'
import { createGrottiApi } from '../grotti/api.ts'
import { askWith } from '../grotti/ask.ts'
import {
  appAt,
  forgetConnection,
  GROTTI_STATE_TTL_SECONDS,
  mintState,
  rememberApp,
  saveConnection,
  spendState,
  tieList,
} from '../grotti/connecting.ts'
import { grottiAddressOf } from '../grotti/http.ts'
import { authorizeUrl, exchangeCode, hasForgottenApp, registerApp, revoke } from '../grotti/oauth.ts'
import { sendRefusal } from '../grotti/refusal.ts'
import { LIST_WAIT_MS, TROUBLED_WAIT_MS, within } from '../grotti/service.ts'
import { grottiSettingFor, hasNeededRights, keepsPantry, troubleOf } from '../grotti/setting.ts'
import { bodyOf, noStore, sendError } from '../http.ts'
import { originOf } from '../shell.ts'
import { openEventNow, todayIso } from './events.ts'

export interface GrottiRouteDeps extends GuardDeps {
  now: () => Date
  config: Config
  http: GrottiHttp
  grotti: Grotti
}

export const GROTTI_NONCE_COOKIE = 'sage_grotti'

const stateOf = (setting: GrottiSetting): GrottiState => {
  if (setting.household_id === null) return 'choosing'

  return keepsPantry(setting) ? 'working' : 'moving'
}

const nonceIn = (header: string | undefined): string | undefined => {
  const present = (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${GROTTI_NONCE_COOKIE}=`))

  return present.length === 1 ? present[0]?.slice(GROTTI_NONCE_COOKIE.length + 1) : undefined
}

export const registerGrottiRoutes = (
  app: FastifyInstance,
  { db, sessions, now, config, http, grotti }: GrottiRouteDeps,
) => {
  const { api } = grotti

  const nonceCookie = (value: string, maxAgeSeconds: number) =>
    [
      `${GROTTI_NONCE_COOKIE}=${value}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/api/admin/grotti',
      `Max-Age=${maxAgeSeconds}`,
      ...(config.secure_cookies ? ['Secure'] : []),
    ].join('; ')

  const burnsAhead = async (): Promise<GrottiBurn[]> => {
    const rows = await db
      .select({
        event_id: event.id,
        name: event.name,
        list_id: grottiList.id,
        list_name: grottiList.name,
        gone_at: grottiList.gone_at,
        refused: grottiList.refused,
      })
      .from(event)
      .leftJoin(eventShopping, eq(eventShopping.event_id, event.id))
      .leftJoin(grottiList, eq(grottiList.id, eventShopping.list_id))
      .where(gte(event.end_date, todayIso(now)))
      .orderBy(asc(event.end_date), asc(event.start_date), asc(event.slug))

    return rows.map(({ event_id, name, list_id, list_name, gone_at, refused }) => ({
      event_id,
      name,
      list:
        list_id === null || list_name === null
          ? null
          : { id: list_id, name: list_name, gone: gone_at !== null, refused: refused === true },
    }))
  }

  const nameOf = async (account_id: string | null): Promise<string | null> => {
    if (account_id === null) return null
    const [row] = await db
      .select({ name: account.name })
      .from(account)
      .where(eq(account.id, account_id))
      .limit(1)

    return row?.name ?? null
  }

  const connectionNow = async (setting: GrottiSetting, has_lists: boolean): Promise<GrottiConnection> => {
    const state = stateOf(setting)
    const households = state === 'choosing' ? await within(api.households(), LIST_WAIT_MS) : undefined
    const { household_id, household_name, move_problem } = setting
    const moving = grotti.moving()

    return {
      address: setting.address,
      read_at: setting.read_at,
      trouble: troubleOf(
        await grottiSettingFor(db),
        state === 'choosing' ? households !== undefined : has_lists,
      ),
      state,
      household: household_id === null ? null : { id: household_id, name: household_name ?? '' },
      households: households?.ok === true ? households.value.map(({ id, name }) => ({ id, name })) : [],
      connected_by_name: await nameOf(setting.connected_by),
      connected_at: setting.connected_at,
      move: { ...moving, problem: moving.running ? null : move_problem },
    }
  }

  const current = async (): Promise<GrottiResponse> => {
    const setting = await grottiSettingFor(db)
    const at = await grotti.link.working()
    const isDown = setting?.trouble === 'unreachable'
    const lists =
      at === undefined
        ? undefined
        : await within(at.api.lists(at.household_id), isDown ? TROUBLED_WAIT_MS : LIST_WAIT_MS)

    return {
      connection:
        setting === undefined ? null : await connectionNow(setting, at === undefined || lists !== undefined),
      lists: lists?.ok === true ? lists.value.map(({ id, name }) => ({ id, name })) : [],
      burns: await burnsAhead(),
    }
  }

  app.get(apiRoutes.getGrotti.fastify, async (_request, reply) => {
    void noStore(reply)

    return await current()
  })

  const appFor = async (address: string, redirect_uri: string): Promise<Answer<string>> => {
    const before = await appAt(db, address)
    if (before?.redirect_uri === redirect_uri) {
      const forgotten = await hasForgottenApp(http, before)
      if (!forgotten.ok) return forgotten
      if (!forgotten.value) return { ok: true, value: before.client_id }
    }

    const registered = await registerApp(http, address, redirect_uri)
    if (registered.ok) await rememberApp(db, { address, client_id: registered.value, redirect_uri })

    return registered
  }

  app.post(apiRoutes.connectGrotti.fastify, async (request, reply) => {
    void noStore(reply)

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) return sendError(reply, 401)

    const body = bodyOf(grottiConnectSchema, request)
    const address = body === undefined ? undefined : grottiAddressOf(body.address)
    const origin = originOf(request, config)
    if (address === undefined || origin === undefined) return sendError(reply, 400)

    const redirect_uri = `${origin}${apiRoutes.finishGrotti.path()}`
    const asking = await appFor(address, redirect_uri)
    if (!asking.ok) return sendRefusal(reply, asking)

    const started = await mintState(db, now(), {
      account_id: viewer.account_id,
      address,
      client_id: asking.value,
      redirect_uri,
    })
    void reply.header('set-cookie', nonceCookie(started.nonce, GROTTI_STATE_TTL_SECONDS))

    return { authorize_url: authorizeUrl(address, started) } satisfies GrottiAuthorizeResponse
  })

  const finished = async (
    {
      address,
      client_id,
      redirect_uri,
      verifier,
      account_id,
    }: NonNullable<Awaited<ReturnType<typeof spendState>>>,
    code: string,
  ): Promise<GrottiOutcome> => {
    const exchanged = await exchangeCode({ http, now }, address, { client_id, redirect_uri, code, verifier })
    if (!exchanged.ok) return 'failed'

    const tokens = exchanged.value
    const theirs = createGrottiApi(askWith(http, { address, access_token: tokens.access_token }))
    const [me, households] = [await theirs.me(), await theirs.households()]

    if (me.ok && !hasNeededRights(me.value)) {
      await revoke(http, address, tokens.refresh_token)

      return 'missing-rights'
    }
    if (!me.ok || !households.ok) {
      await revoke(http, address, tokens.refresh_token)

      return 'failed'
    }

    const before = await grottiSettingFor(db)
    if (before !== undefined) await revoke(http, before.address, before.refresh_token)

    saveConnection(db, now(), before, {
      address,
      client_id,
      tokens,
      account_id,
      households: households.value,
    })
    await grotti.startMove()
    grotti.soon()

    return 'connected'
  }

  app.get<{ Querystring: { code?: unknown; state?: unknown; error?: unknown } }>(
    apiRoutes.finishGrotti.fastify,
    async (request, reply) => {
      void noStore(reply)
      void reply.header('set-cookie', nonceCookie('', 0))

      const back = (outcome: GrottiOutcome) => reply.redirect(adminGrottiPage(outcome))

      const viewer = await viewerFor(request, { db, sessions })
      const { code, state, error } = request.query
      const spent = typeof state === 'string' ? await spendState(db, now(), state) : undefined

      if (error !== undefined) return back('refused')
      if (spent === undefined || typeof code !== 'string') return back('failed')
      if (spent.account_id !== viewer?.account_id || nonceIn(request.headers.cookie) !== spent.nonce) {
        return back('failed')
      }

      const outcome = await finished(spent, code)
      if (outcome !== 'connected') request.log.warn({ outcome }, 'could not connect Grotti')

      return back(outcome)
    },
  )

  const conflict = (reply: FastifyReply) => sendError(reply, 409)

  app.put(apiRoutes.chooseGrottiHousehold.fastify, async (request, reply) => {
    void noStore(reply)

    const body = bodyOf(grottiHouseholdChoiceSchema, request)
    if (body === undefined) return sendError(reply, 400)

    const setting = await grottiSettingFor(db)
    if (setting === undefined || setting.household_id !== null) return conflict(reply)

    const households = await api.households()
    if (!households.ok) return sendRefusal(reply, households)

    const chosen = households.value.find(({ id }) => id === body.household_id)
    if (chosen === undefined) return sendError(reply, 400)

    const there = body.on_both === 'keep_theirs' ? await api.pantry(chosen.id) : undefined
    if (there?.ok === false) return sendRefusal(reply, there)

    const isChosen = db.transaction((tx) => {
      const [saved] = tx
        .update(grottiSetting)
        .set({ household_id: chosen.id, household_name: chosen.name })
        .where(
          and(
            eq(grottiSetting.id, INSTALLATION_ID),
            eq(grottiSetting.connection_id, setting.connection_id),
            isNull(grottiSetting.household_id),
          ),
        )
        .returning({ id: grottiSetting.id })
        .all()
      if (saved !== undefined && there !== undefined) adoptCopy(tx, there.value, now)

      return saved !== undefined
    })
    if (!isChosen || !(await grotti.startMove())) return conflict(reply)

    return await current()
  })

  app.post(apiRoutes.moveToGrotti.fastify, async (_request, reply) => {
    void noStore(reply)

    return (await grotti.startMove()) ? await current() : conflict(reply)
  })

  app.delete(apiRoutes.disconnectGrotti.fastify, async (_request, reply) => {
    void noStore(reply)

    const setting = await grottiSettingFor(db)
    const has_ended =
      setting === undefined ||
      setting.refresh_token === '' ||
      (await revoke(http, setting.address, setting.refresh_token))
    forgetConnection(db)

    return { has_ended } satisfies GrottiDisconnectResponse
  })

  app.put<{ Params: { eventId: string } }>(apiRoutes.setBurnShoppingList.fastify, async (request, reply) => {
    void noStore(reply)

    const body = bodyOf(burnShoppingListSchema, request)
    if (body === undefined) return sendError(reply, 400)

    const open = await openEventNow(db, now, request.params.eventId)
    if (open === undefined) return sendError(reply, 404)

    const at = await grotti.link.working()
    if (at === undefined) return conflict(reply)

    if ('name' in body) {
      const made = await at.api.createList(at.household_id, body.name)
      if (!made.ok) return sendRefusal(reply, made)

      tieList(db, open.id, made.value.list)
    } else if (body.list_id === null) {
      tieList(db, open.id, undefined)
    } else {
      const lists = await at.api.lists(at.household_id)
      if (!lists.ok) return sendRefusal(reply, lists)

      const chosen = lists.value.find(({ id }) => id === body.list_id)
      if (chosen === undefined) return sendError(reply, 400)

      tieList(db, open.id, chosen)
    }
    grotti.soon()

    return await current()
  })
}
