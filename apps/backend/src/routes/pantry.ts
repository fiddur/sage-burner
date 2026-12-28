import type {
  AllergyTag,
  EventPantryResponse,
  PantryItem,
  PantryItemResponse,
  PantryListResponse,
  PantryPlacing,
  PantryStock,
  PantryUpdate,
  Viewer,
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
import { account, pantryHeart, pantryItem, pantryItemPlace, pantryPurchase } from '../db/schema.ts'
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
import { grottiSettingFor, grottiSource, noGrotti } from '../grotti/setting.ts'
import { bodyOf, noStore, sendError } from '../http.ts'
import { addTags, knownTags, setTags, tagsFor } from '../pantry-allergies.ts'
import { heartsFor, purchasesFor, withHeartsAndTicks } from '../pantry-hearts.ts'
import { knownPlacements, placesFor, setPlaces } from '../pantry-places.ts'
import { openEventNow } from './events.ts'

export interface PantryDeps extends GuardDeps {
  now: () => Date
  grotti?: GrottiLink
}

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

export const pantryFor = (db: Database): Promise<PantryItem[]> => listed(db, listing(db).orderBy(byName))

const livePantry = (db: Database): Promise<PantryItem[]> =>
  listed(db, listing(db).where(isNull(pantryItem.withdrawn_at)).orderBy(byName))

const oneItem = async (db: Database, id: string): Promise<PantryItem | undefined> => {
  const [row] = await listing(db).where(eq(pantryItem.id, id)).limit(1)
  if (row === undefined) return undefined

  const [item] = withTags([row], await tagsFor(db, [row.id]), await placesFor(db, [row.id]))

  return item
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

const countHere = (
  db: Database,
  id: string,
  { level, amount, place_id }: PantryStock,
  { account_id, name }: Viewer,
  at: string,
): boolean =>
  db.transaction((tx) => {
    const live = and(eq(pantryItem.id, id), isNull(pantryItem.withdrawn_at))
    const item = tx.select().from(pantryItem).where(live).get()
    if (item === undefined) return false

    const isInOneRoom = place_id !== undefined && item.counts.length > 0
    const counts = isInOneRoom
      ? [
          ...item.counts.filter((count) => count.place_id !== place_id),
          {
            place_id,
            level,
            amounts: amount === null ? [] : [{ amount, unit: item.unit }],
            by_name: level === null ? null : name,
            at: level === null ? null : at,
          },
        ]
      : []

    tx.update(pantryItem)
      .set(
        isInOneRoom
          ? { counts, ...totalsOf(counts, item.unit) }
          : {
              counts,
              stock_level: level,
              stock_amount: amount,
              counted_by: level === null ? null : account_id,
              counted_by_said: null,
              counted_at: level === null ? null : at,
            },
      )
      .where(live)
      .run()

    return true
  })

export const registerPantryRoutes = (
  app: FastifyInstance,
  { db, sessions, now, grotti = noGrotti }: PantryDeps,
) => {
  const { requireApproved } = createGuards({ db, sessions })

  const guarded = { preHandler: requireApproved }

  const answer = async (reply: FastifyReply, id: string) => {
    const item = await oneItem(db, id)

    return item === undefined ? sendError(reply, 404) : ({ item } satisfies PantryItemResponse)
  }

  const writingFor = async ({ account_id, name }: Viewer): Promise<PantryWriting | undefined> => {
    const at = await grotti.working()

    return at && { db, now, at, by: { id: account_id, name: name ?? 'Somebody' } }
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

      const [items, hearts, bought] = await Promise.all([
        livePantry(db),
        heartsFor(db, eventId, mine),
        purchasesFor(db, eventId),
      ])

      return { items: withHeartsAndTicks(items, hearts, bought) } satisfies EventPantryResponse
    },
  )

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
    const item = await oneItem(db, request.params.itemId)

    if (open === undefined || item === undefined || item.withdrawn_at !== null) {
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

  app.put<{ Params: { eventId: string; itemId: string } }>(
    apiRoutes.markPantryBought.fastify,
    guarded,
    async (request, reply) => {
      const on = await onOpenBurn(request, reply)
      if (on === undefined) return reply

      await db
        .insert(pantryPurchase)
        .values({
          event_id: on.eventId,
          item_id: on.itemId,
          bought_by: on.accountId,
          bought_at: now().toISOString(),
        })
        .onConflictDoNothing()

      await db
        .update(pantryItem)
        .set({ need_more_by: null, need_more_at: null })
        .where(eq(pantryItem.id, on.itemId))

      return reply.code(204).send()
    },
  )

  app.delete<{ Params: { eventId: string; itemId: string } }>(
    apiRoutes.unmarkPantryBought.fastify,
    guarded,
    async (request, reply) => {
      const on = await onOpenBurn(request, reply)
      if (on === undefined) return reply

      await db
        .delete(pantryPurchase)
        .where(and(eq(pantryPurchase.event_id, on.eventId), eq(pantryPurchase.item_id, on.itemId)))

      return reply.code(204).send()
    },
  )

  app.put<{ Params: { id: string } }>(apiRoutes.setPantryStock.fastify, guarded, async (request, reply) => {
    void noStore(reply)

    const body = bodyOf(pantryStockSchema, request)
    if (body === undefined) return sendError(reply, 400)

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) return sendError(reply, 401)

    const writing = await writingFor(viewer)
    if (writing !== undefined) {
      const written = await countInGrotti(writing, request.params.id, body)

      return !written.ok && written.why === 'unknown_place'
        ? sendError(reply, 400)
        : await answerWritten(reply, written)
    }

    if (!countHere(db, request.params.id, body, viewer, now().toISOString())) return sendError(reply, 404)

    return await answer(reply, request.params.id)
  })

  app.put<{ Params: { id: string } }>(
    apiRoutes.flagPantryNeedMore.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const viewer = await viewerFor(request, { db, sessions })
      if (viewer === undefined) return sendError(reply, 401)

      const written = await db
        .update(pantryItem)
        .set({ need_more_by: viewer.account_id, need_more_at: now().toISOString() })
        .where(
          and(
            eq(pantryItem.id, request.params.id),
            isNull(pantryItem.withdrawn_at),
            isNull(pantryItem.need_more_at),
          ),
        )
        .returning({ id: pantryItem.id })

      if (written.length === 0) {
        const existing = await oneItem(db, request.params.id)

        if (existing === undefined || existing.withdrawn_at !== null) return sendError(reply, 404)
      }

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
      const item = await oneItem(db, id)
      if (item === undefined || item.withdrawn_at !== null) return sendError(reply, 404)

      const known = await knownPlacements(db, [{ place_id: placeId, spot: body.spot }])
      if (known === undefined) return sendError(reply, 404)

      const viewer = await viewerFor(request, { db, sessions })
      if (viewer === undefined) return sendError(reply, 401)

      const writing = await writingFor(viewer)
      if (writing !== undefined) {
        return await answerWritten(
          reply,
          await putSpotInGrotti(writing, id, { place_id: placeId, spot: body.spot }),
        )
      }

      await db
        .insert(pantryItemPlace)
        .values({ item_id: id, place_id: placeId, spot: body.spot })
        .onConflictDoUpdate({
          target: [pantryItemPlace.item_id, pantryItemPlace.place_id],
          set: { spot: body.spot },
        })

      return await answer(reply, id)
    },
  )

  app.delete<{ Params: { id: string; placeId: string } }>(
    apiRoutes.removePantrySpot.fastify,
    guarded,
    async (request, reply) => {
      void noStore(reply)

      const viewer = await viewerFor(request, { db, sessions })
      if (viewer === undefined) return sendError(reply, 401)

      const { id, placeId } = request.params
      const writing = await writingFor(viewer)

      if (writing !== undefined) {
        const done = await removeSpotInGrotti(writing, id, placeId)

        return done.ok ? reply.code(204).send() : sendRefusal(reply, done)
      }

      await db
        .delete(pantryItemPlace)
        .where(and(eq(pantryItemPlace.item_id, id), eq(pantryItemPlace.place_id, placeId)))

      return reply.code(204).send()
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

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) return sendError(reply, 401)

    const id = randomUUID()
    const writing = await writingFor(viewer)

    if (writing !== undefined) {
      const added = await addToGrotti(writing, id, fields)
      if (!added.ok) return sendRefusal(reply, added)

      await addTags(db, added.item_id, tags)
      const placed = await putInPlaces(writing, added.item_id, placements)

      return await answerWritten(placed.ok ? reply.code(201) : reply, placed)
    }

    await db.insert(pantryItem).values({ ...fields, id, created_at: now().toISOString() })
    await setTags(db, id, tags)
    await setPlaces(db, id, placements)

    const item = await oneItem(db, id)
    if (item === undefined) return sendError(reply, 404)

    return reply.code(201).send({ item } satisfies PantryItemResponse)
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

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) return sendError(reply, 401)

    const writing = await writingFor(viewer)

    if (writing === undefined) {
      if (!isEmptyPatch(fields)) await db.update(pantryItem).set(fields).where(eq(pantryItem.id, existing.id))
      if (placements !== undefined) await setPlaces(db, existing.id, placements)
      await keepHere(existing.id, fields, tags)

      return await answer(reply, existing.id)
    }

    const written = await updateInGrotti(writing, existing.id, { ...fields, places: placements })
    if (written.ok) await keepHere(written.item_id, fields, tags)

    return await answerWritten(reply, written)
  })

  app.delete<{ Params: { id: string } }>(apiRoutes.withdrawPantryItem.fastify, async (request, reply) => {
    void noStore(reply)

    const existing = await oneItem(db, request.params.id)
    if (existing === undefined) return sendError(reply, 404)

    if (existing.withdrawn_at !== null) return reply.code(204).send()

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) return sendError(reply, 401)

    const writing = await writingFor(viewer)

    if (writing !== undefined) {
      const done = await removeInGrotti(writing, existing.id)

      return done.ok ? reply.code(204).send() : sendRefusal(reply, done)
    }

    await db
      .update(pantryItem)
      .set({ withdrawn_at: now().toISOString() })
      .where(eq(pantryItem.id, existing.id))

    return reply.code(204).send()
  })

  app.post<{ Params: { id: string } }>(apiRoutes.restorePantryItem.fastify, async (request, reply) => {
    void noStore(reply)

    const existing = await oneItem(db, request.params.id)
    if (existing === undefined) return sendError(reply, 404)

    if (existing.withdrawn_at === null) return await answer(reply, existing.id)

    const viewer = await viewerFor(request, { db, sessions })
    if (viewer === undefined) return sendError(reply, 401)

    const writing = await writingFor(viewer)
    if (writing !== undefined) return await answerWritten(reply, await restoreInGrotti(writing, existing.id))

    await db.update(pantryItem).set({ withdrawn_at: null }).where(eq(pantryItem.id, existing.id))

    return await answer(reply, existing.id)
  })
}
