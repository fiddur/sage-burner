import type { ShoppingListResponse, ShoppingPutAwayResponse } from '@sage-burner/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import {
  apiRoutes,
  buyingForSchema,
  shoppingClearSchema,
  shoppingPutAwaySchema,
  shoppingTickSchema,
} from '@sage-burner/shared'
import { inArray } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'

import type { GuardDeps } from '../auth/guards.ts'
import type { ActingFor, Answer, Stamp } from '../grotti/api.ts'
import type { Grotti } from '../grotti/service.ts'

import { createGuards } from '../auth/guards.ts'
import { viewerFor } from '../auth/viewer.ts'
import { eventShopping, pantryPlace } from '../db/schema.ts'
import { burnList, shoppingListFor } from '../grotti/lists.ts'
import { sendRefusal } from '../grotti/refusal.ts'
import { grottiSettingFor, troubleOf } from '../grotti/setting.ts'
import { bodyOf, noStore, sendError } from '../http.ts'
import { openEventNow } from './events.ts'

export interface ShoppingDeps extends GuardDeps {
  now: () => Date
  grotti: Grotti
}

type OnBurn = FastifyRequest<{ Params: { eventId: string } }>

export const registerShoppingRoutes = (app: FastifyInstance, { db, sessions, now, grotti }: ShoppingDeps) => {
  const { requireApproved } = createGuards({ db, sessions })
  const guarded = { preHandler: requireApproved }
  const { api } = grotti

  const answer = async (event_id: string): Promise<ShoppingListResponse> =>
    await shoppingListFor(db, await grottiSettingFor(db), event_id)

  const read = async (event_id: string): Promise<ShoppingListResponse> => {
    const { list } = await burnList(db, event_id)
    const has_answered = list === null || (await grotti.keepAndRead(list.id))
    const shown = await answer(event_id)

    return shown.list === null
      ? shown
      : { ...shown, list: { ...shown.list, trouble: troubleOf(shown.list, has_answered) } }
  }

  app.get<{ Params: { eventId: string } }>(
    apiRoutes.getShoppingList.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const open = await openEventNow(db, now, request.params.eventId)
      if (open === undefined) return sendError(reply, 404)

      return await read(open.id)
    },
  )

  app.put<{ Params: { eventId: string } }>(
    apiRoutes.setBuyingFor.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const body = bodyOf(buyingForSchema, request)
      if (body === undefined) return sendError(reply, 400)

      const open = await openEventNow(db, now, request.params.eventId)
      if (open === undefined) return sendError(reply, 404)

      await db
        .insert(eventShopping)
        .values({ event_id: open.id, ...body })
        .onConflictDoUpdate({ target: eventShopping.event_id, set: body })
      grotti.soon()

      return await answer(open.id)
    },
  )

  const shoppingAs = async (
    request: OnBurn,
    reply: FastifyReply,
    seen: number,
  ): Promise<{ list_id: string; items: ReadonlySet<string>; by: ActingFor; stamp: Stamp } | undefined> => {
    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) {
      void sendError(reply, 401)
      return undefined
    }

    const open = await openEventNow(db, now, request.params.eventId)
    const list = open === undefined ? null : (await burnList(db, open.id)).list
    if (list === null || (await grotti.link.working()) === undefined) {
      void sendError(reply, 404)
      return undefined
    }

    return {
      list_id: list.id,
      items: new Set(
        list.items.filter(({ removed }) => !removed).flatMap(({ id, also_ids }) => [id, ...also_ids]),
      ),
      by: { id: viewer.account_id, name: viewer.name ?? 'Somebody' },
      stamp: { id: randomUUID(), made_at: now().toISOString(), seen: Math.min(seen, list.seen) },
    }
  }

  const settled = async (
    reply: FastifyReply,
    list_id: string,
    done: Answer<unknown>,
    said?: ShoppingPutAwayResponse,
  ) => {
    if (!done.ok && done.why !== 'refused') return sendRefusal(reply, done)

    await grotti.read(list_id)
    if (!done.ok) return sendRefusal(reply, done)

    return said === undefined ? reply.code(204).send() : reply.send(said)
  }

  const onItem =
    (deed: typeof api.tick) =>
    async (request: FastifyRequest<{ Params: { eventId: string; itemId: string } }>, reply: FastifyReply) => {
      void noStore(reply)

      const body = bodyOf(shoppingTickSchema, request)
      if (body === undefined) return sendError(reply, 400)

      const on = await shoppingAs(request, reply, body.seen)
      if (on === undefined) return reply

      const { itemId } = request.params
      if (!on.items.has(itemId)) return sendError(reply, 404)

      return await settled(reply, on.list_id, await deed(on.list_id, itemId, on.by, on.stamp))
    }

  app.put<{ Params: { eventId: string; itemId: string } }>(
    apiRoutes.tickShoppingItem.fastify,
    guarded,
    onItem(api.tick),
  )

  app.delete<{ Params: { eventId: string; itemId: string } }>(
    apiRoutes.untickShoppingItem.fastify,
    guarded,
    onItem(api.untick),
  )

  app.post<{ Params: { eventId: string } }>(
    apiRoutes.clearShopping.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const body = bodyOf(shoppingClearSchema, request)
      if (body === undefined) return sendError(reply, 400)

      const on = await shoppingAs(request, reply, body.seen)
      if (on === undefined) return reply

      const here = body.item_ids.filter((id) => on.items.has(id))
      if (here.length === 0) return reply.code(204).send()

      return await settled(reply, on.list_id, await api.clear(on.list_id, here, on.by, on.stamp))
    },
  )

  const roomsInGrotti = async (place_ids: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    const rows = await db
      .select({ id: pantryPlace.id, grotti_place_id: pantryPlace.grotti_place_id })
      .from(pantryPlace)
      .where(inArray(pantryPlace.id, [...new Set(place_ids)]))

    return new Map(
      rows.flatMap(({ id, grotti_place_id }) =>
        grotti_place_id === null ? [] : [[id, grotti_place_id] as const],
      ),
    )
  }

  app.post<{ Params: { eventId: string } }>(
    apiRoutes.putShoppingAway.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const body = bodyOf(shoppingPutAwaySchema, request)
      if (body === undefined) return sendError(reply, 400)

      const on = await shoppingAs(request, reply, body.seen)
      if (on === undefined) return reply

      const here = body.items.filter(({ item_id }) => on.items.has(item_id))
      const gone = body.items.flatMap(({ item_id }) => (on.items.has(item_id) ? [] : item_id))
      const said: ShoppingPutAwayResponse = { gone }
      if (here.length === 0) return reply.send(said)

      const rooms = await roomsInGrotti(here.flatMap(({ place_id }) => place_id ?? []))
      if (here.some(({ place_id }) => place_id !== null && !rooms.has(place_id))) return sendError(reply, 412)

      const put = await api.putAway(
        on.list_id,
        here.map(({ item_id, place_id, amount, unit }) => ({
          item_id,
          ...(place_id === null ? {} : { place_id: rooms.get(place_id) }),
          ...(amount === null ? {} : { amount, unit }),
        })),
        on.by,
        on.stamp,
      )
      if (put.ok) grotti.learn(put.value.changes.flatMap(({ thing }) => thing ?? []))

      return await settled(reply, on.list_id, put, said)
    },
  )
}
