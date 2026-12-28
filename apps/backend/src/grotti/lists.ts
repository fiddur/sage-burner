import type { ShoppingItem, ShoppingListResponse, ShoppingReason } from '@sage-burner/shared'

import { and, asc, eq, exists, gte, inArray, isNotNull, isNull, not, or, sql } from 'drizzle-orm'
import { createHash, randomUUID } from 'node:crypto'

import type { Database } from '../db/index.ts'
import type { GrottiItem } from './answers.ts'
import type { ActingFor, GrottiApi, Refusal } from './api.ts'
import type { GrottiSetting } from './setting.ts'

import {
  account,
  event,
  eventShopping,
  grottiList,
  meal,
  mealIngredient,
  pantryItem,
  pantryPurchase,
} from '../db/schema.ts'
import { todayIso } from '../routes/events.ts'
import { needsFor } from './needs.ts'
import { keepsPantry } from './setting.ts'

export interface ListDeps {
  db: Database
  now: () => Date
  api: GrottiApi
}

export type Told = Refusal | { ok: true }

const DONE: Told = { ok: true }

const SOMEBODY_GONE: ActingFor = { id: 'left', name: 'Somebody who has left' }

const NOBODY_IN_PARTICULAR: ActingFor = { id: 'sage-burner', name: 'Sage Burner' }

const MOST_IN_AN_ID = 60

const digest = (text: string): string => createHash('sha256').update(text).digest('hex')

export const isGone = (told: Told): boolean =>
  !told.ok && told.why === 'refused' && (told.status === 404 || told.status === 410)

const isCutOff = (told: Told): boolean => !told.ok && told.why !== 'refused'

const forgotten = { need_more_list_id: null, need_more_item_id: null }

const isTied = (db: Database) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(eventShopping)
      .where(eq(eventShopping.list_id, grottiList.id)),
  )

const noteGone = async ({ db, now }: ListDeps, list_id: string) => {
  await db
    .update(grottiList)
    .set({ gone_at: now().toISOString() })
    .where(and(eq(grottiList.id, list_id), isNull(grottiList.gone_at)))
  await db.update(pantryItem).set(forgotten).where(eq(pantryItem.need_more_list_id, list_id))
}

const letGo = async ({ db, api }: ListDeps, list_id: string): Promise<Told> => {
  const told = await api.replaceNeeds(list_id, [])
  if (!told.ok && !isGone(told)) return told

  await db.update(grottiList).set({ sent_hash: null }).where(eq(grottiList.id, list_id))
  await db.delete(grottiList).where(and(eq(grottiList.id, list_id), not(isTied(db))))

  return DONE
}

const sendNeeds = async (
  deps: ListDeps,
  { id, sent_hash }: { id: string; sent_hash: string | null },
): Promise<Told> => {
  const needs = await needsFor(deps.db, todayIso(deps.now), id)
  const hash = digest(JSON.stringify(needs))
  if (hash === sent_hash) return DONE

  const told = await deps.api.replaceNeeds(id, needs)
  if (isGone(told)) {
    await noteGone(deps, id)

    return DONE
  }
  if (told.ok) await deps.db.update(grottiList).set({ sent_hash: hash }).where(eq(grottiList.id, id))

  return told
}

const listsInUse = async ({ db, now }: ListDeps): Promise<string[]> => {
  const rows = await db
    .select({ id: grottiList.id })
    .from(event)
    .innerJoin(eventShopping, eq(eventShopping.event_id, event.id))
    .innerJoin(grottiList, eq(grottiList.id, eventShopping.list_id))
    .where(and(gte(event.end_date, todayIso(now)), isNull(grottiList.gone_at)))
    .orderBy(asc(event.end_date), asc(event.start_date), asc(event.slug))

  return rows.map(({ id }) => id)
}

const flagged = (db: Database) =>
  db
    .select({
      id: pantryItem.id,
      name: pantryItem.name,
      thing_id: pantryItem.grotti_thing_id,
      withdrawn_at: pantryItem.withdrawn_at,
      by: pantryItem.need_more_by,
      by_name: account.name,
      at: pantryItem.need_more_at,
      list_id: pantryItem.need_more_list_id,
      item_id: pantryItem.need_more_item_id,
    })
    .from(pantryItem)
    .leftJoin(account, eq(account.id, pantryItem.need_more_by))
    .where(or(isNotNull(pantryItem.need_more_at), isNotNull(pantryItem.need_more_item_id)))
    .orderBy(asc(pantryItem.need_more_at), asc(pantryItem.id))

type Flagged = Awaited<ReturnType<typeof flagged>>[number]

const named = (by: string, name: string | null): ActingFor => ({ id: by, name: name ?? 'Somebody' })

const flaggedBy = ({ by, by_name }: Flagged): ActingFor => (by === null ? SOMEBODY_GONE : named(by, by_name))

const isIt =
  (item_id: string) =>
  ({ id, also_ids }: GrottiItem): boolean =>
    id === item_id || also_ids.includes(item_id)

const isOnlyOurs = ({ parts, ticks, comments }: GrottiItem): boolean =>
  parts.length === 1 && parts[0]?.kind === 'added' && ticks.length === 0 && comments === 0

const takeBack = async (
  { db, api }: ListDeps,
  one: Flagged,
  list_id: string,
  item_id: string,
): Promise<Told> => {
  const forget = () =>
    db
      .update(pantryItem)
      .set(forgotten)
      .where(and(eq(pantryItem.id, one.id), eq(pantryItem.need_more_item_id, item_id)))

  const read = await api.list(list_id)
  if (!read.ok && !isGone(read)) return read

  const there = read.ok ? read.value.items.find(isIt(item_id)) : undefined
  if (there !== undefined && isOnlyOurs(there)) {
    const by = one.at === null ? NOBODY_IN_PARTICULAR : flaggedBy(one)
    const removed = await api.removeItem(list_id, there.id, by)
    if (!removed.ok && !isGone(removed)) return removed
  }

  await forget()

  return DONE
}

const putOn = async (deps: ListDeps, one: Flagged, at: string, list_id: string): Promise<Told> => {
  const { db, api } = deps
  const item_id = one.item_id ?? randomUUID()
  const same = and(eq(pantryItem.id, one.id), eq(pantryItem.need_more_at, at))

  await db.update(pantryItem).set({ need_more_item_id: item_id }).where(same)

  const read = await api.list(list_id)
  if (isGone(read)) {
    await noteGone(deps, list_id)

    return DONE
  }
  if (!read.ok) return read

  const told = await api.addItem(
    list_id,
    { id: item_id, name: one.name, ...(one.thing_id === null ? {} : { thing_id: one.thing_id }) },
    flaggedBy(one),
    { id: digest(`${item_id} ${list_id}`).slice(0, MOST_IN_AN_ID), made_at: at, seen: read.value.seen },
  )
  if (isGone(told)) {
    await noteGone(deps, list_id)

    return DONE
  }
  if (!told.ok) return told

  await db
    .update(pantryItem)
    .set({ need_more_list_id: list_id })
    .where(and(eq(pantryItem.id, one.id), eq(pantryItem.need_more_item_id, item_id)))

  return DONE
}

const settle = async (deps: ListDeps, one: Flagged, in_use: readonly string[]): Promise<Told> => {
  const [soonest] = in_use
  const wanted = one.at !== null && one.withdrawn_at === null

  if (one.list_id !== null && one.item_id !== null) {
    const well_placed = in_use.includes(one.list_id) || soonest === undefined
    if (wanted && well_placed) return DONE

    const told = await takeBack(deps, one, one.list_id, one.item_id)
    if (!told.ok || !wanted) return told
  }

  if (one.at === null) {
    if (one.item_id !== null && soonest !== undefined) {
      return await takeBack(deps, one, soonest, one.item_id)
    }

    await deps.db
      .update(pantryItem)
      .set(forgotten)
      .where(and(eq(pantryItem.id, one.id), isNull(pantryItem.need_more_at)))

    return DONE
  }
  if (!wanted || soonest === undefined) return DONE

  return await putOn(deps, one.list_id === null ? one : { ...one, item_id: null }, one.at, soonest)
}

export const keepLists = async (deps: ListDeps): Promise<Refusal[]> => {
  const { db } = deps
  const refusals: Refusal[] = []

  const going = (told: Told): boolean => {
    if (!told.ok) refusals.push(told)

    return !isCutOff(told)
  }

  const untied = await db
    .select({ id: grottiList.id })
    .from(grottiList)
    .where(not(isTied(db)))
    .orderBy(asc(grottiList.id))
  for (const { id } of untied) if (!going(await letGo(deps, id))) return refusals

  const tied = await db
    .select({ id: grottiList.id, sent_hash: grottiList.sent_hash })
    .from(grottiList)
    .where(and(isTied(db), isNull(grottiList.gone_at)))
    .orderBy(asc(grottiList.id))
  for (const one of tied) if (!going(await sendNeeds(deps, one))) return refusals

  for (const one of await flagged(db)) {
    if (!going(await settle(deps, one, await listsInUse(deps)))) return refusals
  }

  return refusals
}

export const readList = async (deps: ListDeps, list_id: string): Promise<Told> => {
  const { db, api, now } = deps
  const read = await api.list(list_id)
  if (isGone(read)) await noteGone(deps, list_id)
  if (!read.ok) return read

  const { list, items } = read.value
  const there = new Set(items.flatMap(({ id, also_ids }) => [id, ...also_ids]))

  db.transaction((tx) => {
    tx.update(grottiList)
      .set({ name: list.name, items, read_at: now().toISOString(), gone_at: null })
      .where(eq(grottiList.id, list_id))
      .run()

    const waiting = tx
      .select({ id: pantryItem.id, item_id: pantryItem.need_more_item_id })
      .from(pantryItem)
      .where(and(eq(pantryItem.need_more_list_id, list_id), isNotNull(pantryItem.need_more_item_id)))
      .all()

    const cleared = waiting.filter(({ item_id }) => item_id !== null && !there.has(item_id))
    if (cleared.length === 0) return

    tx.update(pantryItem)
      .set({ need_more_by: null, need_more_at: null, ...forgotten })
      .where(
        inArray(
          pantryItem.id,
          cleared.map(({ id }) => id),
        ),
      )
      .run()
  })

  return DONE
}

export const burnList = async (
  db: Database,
  event_id: string,
): Promise<{ list: typeof grottiList.$inferSelect | null; buying_for: number | null }> => {
  const [row] = await db
    .select({ list: grottiList, buying_for: eventShopping.buying_for })
    .from(eventShopping)
    .leftJoin(grottiList, eq(grottiList.id, eventShopping.list_id))
    .where(eq(eventShopping.event_id, event_id))
    .limit(1)

  return row ?? { list: null, buying_for: null }
}

const pantryIdsOf = async (db: Database, items: readonly GrottiItem[]) => {
  const things = items.flatMap(({ thing_id }) => thing_id ?? [])
  const rows =
    things.length === 0
      ? []
      : await db
          .select({ id: pantryItem.id, thing_id: pantryItem.grotti_thing_id })
          .from(pantryItem)
          .where(inArray(pantryItem.grotti_thing_id, things))

  return new Map(rows.map(({ id, thing_id }) => [thing_id, id]))
}

const tickedBefore = async (db: Database, event_id: string): Promise<string[]> => {
  const lines = await db
    .select({ written: mealIngredient.name, picked: pantryItem.name })
    .from(mealIngredient)
    .innerJoin(meal, eq(meal.id, mealIngredient.meal_id))
    .leftJoin(pantryItem, eq(pantryItem.id, mealIngredient.pantry_item_id))
    .where(and(eq(meal.event_id, event_id), isNotNull(mealIngredient.bought_at)))

  const things = await db
    .select({ name: pantryItem.name })
    .from(pantryPurchase)
    .innerJoin(pantryItem, eq(pantryItem.id, pantryPurchase.item_id))
    .where(eq(pantryPurchase.event_id, event_id))

  const names = [
    ...lines.flatMap((one) => one.picked ?? one.written ?? []),
    ...things.map(({ name }) => name),
  ]
  const once = new Map(names.map((name) => [name.trim().toLowerCase(), name.trim()]))

  return [...once.values()].sort((one, other) => one.toLowerCase().localeCompare(other.toLowerCase()))
}

const reasonOf = ({ kind, by, label, amount, unit }: GrottiItem['parts'][number]): ShoppingReason => ({
  kind,
  label: kind === 'added' ? null : label,
  amount,
  unit,
  by_name: kind === 'need' ? null : (by?.name ?? null),
})

const asShoppingItem = (item: GrottiItem, pantry_item_id: string | null): ShoppingItem => {
  const [tick] = item.ticks

  return {
    id: item.id,
    name: item.name,
    pantry_item_id,
    reasons: item.parts.map(reasonOf),
    needed: item.total,
    to_buy: item.to_buy,
    bought: item.bought.map(({ by, amount, unit }) => ({ amount, unit, by_name: by.name })),
    enough: item.enough,
    kept: item.kept,
    ticked: tick === undefined ? null : { by_name: tick.by.name, at: tick.at },
  }
}

export const shoppingListFor = async (
  db: Database,
  setting: GrottiSetting | undefined,
  event_id: string,
): Promise<ShoppingListResponse> => {
  const { list, buying_for } = await burnList(db, event_id)
  if (list === null || setting === undefined || !keepsPantry(setting)) return { list: null, buying_for }

  const items = list.items.filter(({ removed }) => !removed)
  const pantry_ids = await pantryIdsOf(db, items)

  return {
    list: {
      name: list.name,
      url: `${setting.address}/lists/${encodeURIComponent(list.id)}`,
      read_at: list.read_at,
      trouble: setting.trouble,
      gone: list.gone_at !== null,
      items: items.map((item) => asShoppingItem(item, pantry_ids.get(item.thing_id) ?? null)),
      ticked_before: await tickedBefore(db, event_id),
    },
    buying_for,
  }
}
