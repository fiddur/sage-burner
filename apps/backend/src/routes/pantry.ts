import type {
  AllergyTag,
  EventPantryResponse,
  PantryItem,
  PantryItemResponse,
  PantryListResponse,
  PantryPlacesResponse,
  PantryPlacing,
  PantryUpdate,
} from '@sage-burner/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import {
  apiRoutes,
  pantryCreateSchema,
  pantrySpotSchema,
  pantryStockSchema,
  pantryUpdateSchema,
} from '@sage-burner/shared'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { randomUUID } from 'node:crypto'

import type { GuardDeps } from '../auth/guards.ts'
import type { Database } from '../db/index.ts'
import type { Refusal } from '../grotti/api.ts'
import type { PantryWriting } from '../grotti/pantry-writes.ts'
import type { GrottiLink } from '../grotti/setting.ts'

import { attendanceFor } from '../attendances.ts'
import { createGuards } from '../auth/guards.ts'
import { viewerFor } from '../auth/viewer.ts'
import { isEmptyPatch } from '../db/patch.ts'
import { account, pantryHeart, pantryItem } from '../db/schema.ts'
import { nameKey } from '../grotti/copy.ts'
import { countsSaid, totalsOf } from '../grotti/counts.ts'
import {
  addToGrotti,
  countInGrotti,
  putInPlaces,
  putSpotInGrotti,
  removeInGrotti,
  removeSpotInGrotti,
  restoreInGrotti,
  updateInGrotti,
} from '../grotti/pantry-writes.ts'
import { sendRefusal } from '../grotti/refusal.ts'
import { grottiSettingFor, grottiSource } from '../grotti/setting.ts'
import { bodyOf, noStore, sendError } from '../http.ts'
import { addTags, knownTags, setTags, tagsFor } from '../pantry-allergies.ts'
import { heartsFor, withHearts } from '../pantry-hearts.ts'
import { knownPlacements, pantryPlacesFor, placesFor } from '../pantry-places.ts'
import { openEventNow } from './events.ts'

export interface PantryDeps extends GuardDeps {
  now: () => Date
  grotti: GrottiLink
}

const NOT_CONNECTED: Refusal = { ok: false, why: 'stopped' }

const asker = alias(account, 'asker')

const columns = {
  id: pantryItem.id,
  kind: pantryItem.kind,
  name: pantryItem.name,
  unit: pantryItem.unit,
  note: pantryItem.note,
  stock_level: pantryItem.stock_level,
  stock_amount: pantryItem.stock_amount,
  counted_by: pantryItem.counted_by,
  counted_by_name: account.name,
  counted_by_said: pantryItem.counted_by_said,
  counted_at: pantryItem.counted_at,
  counts: pantryItem.counts,
  unchecked: pantryItem.unchecked,
  need_more_by: pantryItem.need_more_by,
  need_more_by_name: asker.name,
  need_more_at: pantryItem.need_more_at,
  withdrawn_at: pantryItem.withdrawn_at,
  created_at: pantryItem.created_at,
}

const byName = sql`lower(trim(${pantryItem.name}))`

const listing = (db: Database) =>
  db
    .select(columns)
    .from(pantryItem)
    .leftJoin(account, eq(account.id, pantryItem.counted_by))
    .leftJoin(asker, eq(asker.id, pantryItem.need_more_by))

type Bare = Awaited<ReturnType<typeof listing>>[number]

const withTags = (
  rows: readonly Bare[],
  tags: ReadonlyMap<string, AllergyTag[]>,
  places: ReadonlyMap<string, PantryPlacing[]>,
): PantryItem[] =>
  rows.map(({ need_more_by, need_more_by_name, need_more_at, counted_by_said, ...row }) => ({
    ...row,
    counted_by_name: row.counted_by_name ?? counted_by_said,
    counts: countsSaid(row.counts, row.unit),
    need_more:
      need_more_at === null ? null : { by: need_more_by, by_name: need_more_by_name, at: need_more_at },
    allergies: tags.get(row.id) ?? [],
    places: places.get(row.id) ?? [],
  }))

const listed = async (db: Database, rows: Promise<Bare[]>): Promise<PantryItem[]> =>
  withTags(...(await Promise.all([rows, tagsFor(db), placesFor(db)])))

const pantryFor = (db: Database): Promise<PantryItem[]> => listed(db, listing(db).orderBy(byName))

const livePantry = (db: Database): Promise<PantryItem[]> =>
  listed(db, listing(db).where(isNull(pantryItem.withdrawn_at)).orderBy(byName))

const oneItem = async (db: Database, id: string): Promise<PantryItem | undefined> => {
  const [row] = await listing(db).where(eq(pantryItem.id, id)).limit(1)
  if (row === undefined) return undefined

  const [item] = withTags([row], await tagsFor(db, [row.id]), await placesFor(db, [row.id]))

  return item
}

const liveItem = async (db: Database, id: string): Promise<PantryItem | undefined> => {
  const item = await oneItem(db, id)

  return item?.withdrawn_at === null ? item : undefined
}

const nameTaken = async (db: Database, name: string, except?: string): Promise<boolean> => {
  const rows = await db
    .select({ id: pantryItem.id })
    .from(pantryItem)
    .where(sql`${byName} = lower(trim(${name}))`)

  return rows.some((row) => row.id !== except)
}

const isTakenByAnother = async (
  db: Database,
  { id, name }: Pick<PantryItem, 'id' | 'name'>,
  wanted: string | undefined,
): Promise<boolean> =>
  wanted !== undefined && nameKey(wanted) !== nameKey(name) && (await nameTaken(db, wanted, id))

const knownParts = async (
  db: Database,
  { allergy_item_ids, places }: Pick<PantryUpdate, 'allergy_item_ids' | 'places'>,
) => {
  const tags = await knownTags(db, allergy_item_ids ?? [])
  const placements = await knownPlacements(db, places ?? [])
  if (tags === undefined || placements === undefined) return undefined

  return {
    tags: allergy_item_ids === undefined ? undefined : tags,
    placements: places === undefined ? undefined : placements,
  }
}

export const registerPantryRoutes = (app: FastifyInstance, { db, sessions, now, grotti }: PantryDeps) => {
  const { requireApproved } = createGuards({ db, sessions })

  const guarded = { preHandler: requireApproved }

  const answer = async (reply: FastifyReply, id: string) => {
    const item = await oneItem(db, id)

    return item === undefined ? sendError(reply, 404) : ({ item } satisfies PantryItemResponse)
  }

  const writingFor = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<PantryWriting | undefined> => {
    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) {
      void sendError(reply, 401)
      return undefined
    }

    const at = await grotti.working()
    if (at === undefined) {
      void sendRefusal(reply, NOT_CONNECTED)
      return undefined
    }

    return { db, now, at, by: { id: viewer.account_id, name: viewer.name ?? 'Somebody' } }
  }

  const answerWritten = async (reply: FastifyReply, written: Refusal | { ok: true; item_id: string }) =>
    written.ok ? await answer(reply, written.item_id) : sendRefusal(reply, written)

  app.get(apiRoutes.getPantry.fastify, guarded, async (_request, reply) => {
    void noStore(reply)
    const has_answered = await grotti.refresh()

    return {
      items: await pantryFor(db),
      grotti: grottiSource(await grottiSettingFor(db), has_answered),
    } satisfies PantryListResponse
  })

  app.get<{ Params: { eventId: string } }>(
    apiRoutes.getEventPantry.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const viewer = await viewerFor(request, { db, sessions })
      if (viewer === undefined) return sendError(reply, 401)

      await grotti.refresh()

      const { eventId } = request.params
      const mine = await attendanceFor(db, eventId, viewer.account_id)

      const [items, hearts] = await Promise.all([livePantry(db), heartsFor(db, eventId, mine)])

      return { items: withHearts(items, hearts) } satisfies EventPantryResponse
    },
  )

  app.get(apiRoutes.getPantryPlaces.fastify, guarded, async (_request, reply) => {
    void reply.header('cache-control', 'no-cache')
    await grotti.refresh()

    return { places: await pantryPlacesFor(db) } satisfies PantryPlacesResponse
  })

  const onOpenBurn = async (
    request: FastifyRequest<{ Params: { eventId: string; itemId: string } }>,
    reply: FastifyReply,
  ): Promise<{ eventId: string; itemId: string; accountId: string } | undefined> => {
    void noStore(reply)

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) {
      void sendError(reply, 401)
      return undefined
    }

    const open = await openEventNow(db, now, request.params.eventId)
    const item = await liveItem(db, request.params.itemId)

    if (open === undefined || item === undefined) {
      void sendError(reply, 404)
      return undefined
    }

    return { eventId: open.id, itemId: item.id, accountId: viewer.account_id }
  }

  app.put<{ Params: { eventId: string; itemId: string } }>(
    apiRoutes.heartPantryItem.fastify,
    guarded,
    async (request, reply) => {
      const on = await onOpenBurn(request, reply)
      if (on === undefined) return reply

      const mine = await attendanceFor(db, on.eventId, on.accountId)
      if (mine === undefined) return sendError(reply, 400, 'not_attending')

      await db.insert(pantryHeart).values({ item_id: on.itemId, attendance_id: mine }).onConflictDoNothing()

      return reply.code(204).send()
    },
  )

  app.delete<{ Params: { eventId: string; itemId: string } }>(
    apiRoutes.unheartPantryItem.fastify,
    guarded,
    async (request, reply) => {
      const on = await onOpenBurn(request, reply)
      if (on === undefined) return reply

      const mine = await attendanceFor(db, on.eventId, on.accountId)

      if (mine !== undefined) {
        await db
          .delete(pantryHeart)
          .where(and(eq(pantryHeart.item_id, on.itemId), eq(pantryHeart.attendance_id, mine)))
      }

      return reply.code(204).send()
    },
  )

  app.put<{ Params: { id: string } }>(apiRoutes.setPantryStock.fastify, guarded, async (request, reply) => {
    void noStore(reply)

    const body = bodyOf(pantryStockSchema, request)
    if (body === undefined) return sendError(reply, 400)

    const item = await liveItem(db, request.params.id)
    if (item === undefined) return sendError(reply, 404)

    const writing = await writingFor(request, reply)
    if (writing === undefined) return reply

    const written = await countInGrotti(writing, item.id, body)

    return !written.ok && written.why === 'unknown_place'
      ? sendError(reply, 400)
      : await answerWritten(reply, written)
  })

  app.put<{ Params: { id: string } }>(
    apiRoutes.flagPantryNeedMore.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const item = await liveItem(db, request.params.id)
      if (item === undefined) return sendError(reply, 404)

      const writing = await writingFor(request, reply)
      if (writing === undefined) return reply

      await db
        .update(pantryItem)
        .set({ need_more_by: writing.by.id, need_more_at: now().toISOString() })
        .where(
          and(eq(pantryItem.id, item.id), isNull(pantryItem.withdrawn_at), isNull(pantryItem.need_more_at)),
        )

      return reply.code(204).send()
    },
  )

  app.delete<{ Params: { id: string } }>(
    apiRoutes.unflagPantryNeedMore.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      await db
        .update(pantryItem)
        .set({ need_more_by: null, need_more_at: null })
        .where(eq(pantryItem.id, request.params.id))

      return reply.code(204).send()
    },
  )

  app.put<{ Params: { id: string; placeId: string } }>(
    apiRoutes.putPantrySpot.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const body = bodyOf(pantrySpotSchema, request)
      if (body === undefined) return sendError(reply, 400)

      const { id, placeId } = request.params
      if ((await liveItem(db, id)) === undefined) return sendError(reply, 404)

      const placement = { place_id: placeId, spot: body.spot }
      if ((await knownPlacements(db, [placement])) === undefined) return sendError(reply, 404)

      const writing = await writingFor(request, reply)
      if (writing === undefined) return reply

      return await answerWritten(reply, await putSpotInGrotti(writing, id, placement))
    },
  )

  app.delete<{ Params: { id: string; placeId: string } }>(
    apiRoutes.removePantrySpot.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const writing = await writingFor(request, reply)
      if (writing === undefined) return reply

      const done = await removeSpotInGrotti(writing, request.params.id, request.params.placeId)

      return done.ok ? reply.code(204).send() : sendRefusal(reply, done)
    },
  )

  app.post(apiRoutes.addPantryItem.fastify, async (request, reply) => {
    void noStore(reply)

    const body = bodyOf(pantryCreateSchema, request)
    if (body === undefined) return sendError(reply, 400)

    const { allergy_item_ids, places, ...fields } = body
    const tags = await knownTags(db, allergy_item_ids)
    const placements = await knownPlacements(db, places)
    if (tags === undefined || placements === undefined) return sendError(reply, 400)
    if (await nameTaken(db, fields.name)) return sendError(reply, 409)

    const writing = await writingFor(request, reply)
    if (writing === undefined) return reply

    const added = await addToGrotti(writing, randomUUID(), fields)
    if (!added.ok) return sendRefusal(reply, added)

    await addTags(db, added.item_id, tags)
    const placed = await putInPlaces(writing, added.item_id, placements)

    return await answerWritten(placed.ok ? reply.code(201) : reply, placed)
  })

  const keepHere = async (
    id: string,
    { kind, unit }: Pick<PantryUpdate, 'kind' | 'unit'>,
    tags: readonly string[] | undefined,
  ) => {
    db.transaction((tx) => {
      const item = tx.select().from(pantryItem).where(eq(pantryItem.id, id)).get()
      if (item === undefined) return

      const totals = item.counts.length === 0 ? {} : totalsOf(item.counts, unit ?? item.unit)
      tx.update(pantryItem)
        .set({ kind, unit, unchecked: false, ...totals })
        .where(eq(pantryItem.id, id))
        .run()
    })
    if (tags !== undefined) await setTags(db, id, tags)
  }

  app.patch<{ Params: { id: string } }>(apiRoutes.updatePantryItem.fastify, async (request, reply) => {
    void noStore(reply)

    const body = bodyOf(pantryUpdateSchema, request)
    if (body === undefined || isEmptyPatch(body)) return sendError(reply, 400)

    const { allergy_item_ids, places, ...fields } = body
    const parts = await knownParts(db, { allergy_item_ids, places })
    if (parts === undefined) return sendError(reply, 400)

    const { tags, placements } = parts
    const existing = await oneItem(db, request.params.id)
    if (existing === undefined) return sendError(reply, 404)

    if (await isTakenByAnother(db, existing, fields.name)) return sendError(reply, 409)

    const writing = await writingFor(request, reply)
    if (writing === undefined) return reply

    const written = await updateInGrotti(writing, existing.id, { ...fields, places: placements })
    if (written.ok) await keepHere(written.item_id, fields, tags)

    return await answerWritten(reply, written)
  })

  app.delete<{ Params: { id: string } }>(apiRoutes.withdrawPantryItem.fastify, async (request, reply) => {
    void noStore(reply)

    const existing = await oneItem(db, request.params.id)
    if (existing === undefined) return sendError(reply, 404)

    if (existing.withdrawn_at !== null) return reply.code(204).send()

    const writing = await writingFor(request, reply)
    if (writing === undefined) return reply

    const done = await removeInGrotti(writing, existing.id)

    return done.ok ? reply.code(204).send() : sendRefusal(reply, done)
  })

  app.post<{ Params: { id: string } }>(apiRoutes.restorePantryItem.fastify, async (request, reply) => {
    void noStore(reply)

    const existing = await oneItem(db, request.params.id)
    if (existing === undefined) return sendError(reply, 404)

    if (existing.withdrawn_at === null) return await answer(reply, existing.id)

    const writing = await writingFor(request, reply)
    if (writing === undefined) return reply

    return await answerWritten(reply, await restoreInGrotti(writing, existing.id))
  })
}
