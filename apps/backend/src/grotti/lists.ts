import type { Quantity, ShoppingItem, ShoppingListResponse, ShoppingReason } from '@sage-burner/shared'

import { roundUp } from '@sage-burner/shared'
import { and, asc, eq, exists, gte, inArray, isNotNull, isNull, lte, not, or, sql } from 'drizzle-orm'
import { createHash, randomUUID } from 'node:crypto'

import type { Database } from '../db/index.ts'
import type { GrottiDone, GrottiItem } from './answers.ts'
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
import { nameKey } from './copy.ts'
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
  await db.update(grottiList).set({ gone_at: now().toISOString() }).where(eq(grottiList.id, list_id))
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
  if (isCutOff(told)) return told

  await deps.db
    .update(grottiList)
    .set(told.ok ? { sent_hash: hash, refused: false } : { refused: true })
    .where(eq(grottiList.id, id))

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

const hasAdded = ({ parts }: GrottiItem): boolean => parts.some(({ kind }) => kind === 'added')

const isOnlyOurs = (item: GrottiItem): boolean =>
  item.parts.length === 1 && hasAdded(item) && item.comments === 0

type TakenBack = Refusal | { ok: true; was: 'cleared' | 'gone' | 'in_the_cart' | 'taken' | 'there' }

const takeBack = async (
  { api }: ListDeps,
  one: Flagged,
  list_id: string,
  item_id: string,
): Promise<TakenBack> => {
  const read = await api.list(list_id)
  if (!read.ok) return isGone(read) ? { ok: true, was: 'gone' } : read

  const there = read.value.items.find(isIt(item_id))
  if (there === undefined) return { ok: true, was: 'cleared' }
  if (there.ticks.length > 0) return { ok: true, was: 'in_the_cart' }
  if (!isOnlyOurs(there)) return { ok: true, was: hasAdded(there) ? 'there' : 'gone' }

  const by = one.at === null ? NOBODY_IN_PARTICULAR : flaggedBy(one)
  const removed = await api.removeItem(list_id, there.id, by)
  if (!removed.ok && !isGone(removed)) return removed

  return { ok: true, was: 'taken' }
}

const putOn = async (deps: ListDeps, one: Flagged & { at: string }, list_id: string): Promise<Told> => {
  const { db, api } = deps
  const { at } = one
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

const forget = async ({ db }: ListDeps, one: Flagged, item_id: string) => {
  await db
    .update(pantryItem)
    .set(forgotten)
    .where(and(eq(pantryItem.id, one.id), eq(pantryItem.need_more_item_id, item_id)))
}

const letGoOfFlag = async (
  deps: ListDeps,
  one: Flagged,
  { list_id, item_id }: { list_id: string; item_id: string },
): Promise<Told> => {
  const taken = await takeBack(deps, one, list_id, item_id)
  if (taken.ok && taken.was !== 'there' && taken.was !== 'in_the_cart') await forget(deps, one, item_id)

  return taken
}

const moveFlag = async (
  deps: ListDeps,
  one: Flagged & { at: string },
  { list_id, item_id }: { list_id: string; item_id: string },
  soonest: string,
): Promise<Told> => {
  const taken = await takeBack(deps, one, list_id, item_id)
  if (!taken.ok) return taken

  if (taken.was === 'cleared' || taken.was === 'in_the_cart') {
    await deps.db
      .update(pantryItem)
      .set({ need_more_by: null, need_more_at: null, ...forgotten })
      .where(and(eq(pantryItem.id, one.id), eq(pantryItem.need_more_item_id, item_id)))

    return DONE
  }
  await forget(deps, one, item_id)

  return await putOn(deps, { ...one, item_id: null }, soonest)
}

const settle = async (deps: ListDeps, one: Flagged, in_use: readonly string[]): Promise<Told> => {
  const [soonest] = in_use
  const { at, item_id } = one
  const list_id = one.list_id ?? soonest

  if (at === null || one.withdrawn_at !== null) {
    return item_id === null || list_id === undefined
      ? DONE
      : await letGoOfFlag(deps, one, { list_id, item_id })
  }
  if (soonest === undefined) return DONE
  if (one.list_id === null || item_id === null) return await putOn(deps, { ...one, at }, soonest)
  if (in_use.includes(one.list_id)) return DONE

  return await moveFlag(deps, { ...one, at }, { list_id: one.list_id, item_id }, soonest)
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

const UNASKED_FOR_MS = 60 * 60 * 1000

export const listsToRead = async ({ db, now }: ListDeps): Promise<string[]> => {
  const with_flags = await db
    .selectDistinct({ id: grottiList.id })
    .from(pantryItem)
    .innerJoin(grottiList, eq(grottiList.id, pantryItem.need_more_list_id))
    .where(isNull(grottiList.gone_at))
    .orderBy(asc(grottiList.id))

  const long_ago = new Date(now().getTime() - UNASKED_FOR_MS).toISOString()
  const last_asked = sql`coalesce(${grottiList.gone_at}, ${grottiList.read_at}, '')`
  const unasked = await db
    .selectDistinct({ id: grottiList.id })
    .from(event)
    .innerJoin(eventShopping, eq(eventShopping.event_id, event.id))
    .innerJoin(grottiList, eq(grottiList.id, eventShopping.list_id))
    .where(and(gte(event.end_date, todayIso(now)), lte(last_asked, long_ago)))
    .orderBy(asc(grottiList.id))

  return [...new Set([...with_flags, ...unasked].map(({ id }) => id))]
}

export const readList = async (deps: ListDeps, list_id: string): Promise<Told> => {
  const { db, api, now } = deps
  const read = await api.list(list_id)
  if (isGone(read)) await noteGone(deps, list_id)
  if (!read.ok) return read

  const { list, items, seen } = read.value
  const there = new Set(items.flatMap(({ id, also_ids }) => [id, ...also_ids]))

  db.transaction((tx) => {
    const before = tx
      .select({ seen: grottiList.seen })
      .from(grottiList)
      .where(eq(grottiList.id, list_id))
      .get()
    const wasRestoredFromBackup = seen < (before?.seen ?? 0)

    tx.update(grottiList)
      .set({ name: list.name, items, seen, read_at: now().toISOString(), gone_at: null, gone_told_at: null })
      .where(eq(grottiList.id, list_id))
      .run()

    if (wasRestoredFromBackup) {
      tx.update(grottiList).set({ sent_hash: null }).where(eq(grottiList.id, list_id)).run()
      tx.update(pantryItem)
        .set({ need_more_list_id: null })
        .where(eq(pantryItem.need_more_list_id, list_id))
        .run()
      return
    }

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

const roundedUp = ({ amount, unit }: Quantity): Quantity => ({ amount: roundUp(amount, unit), unit })

const doneBy = ({ by, at }: GrottiDone) => ({ by_name: by.name, at })

const asShoppingItem = (item: GrottiItem, pantry_item_id: string | null): ShoppingItem => {
  const [tick] = item.ticks
  const { put_away } = item

  return {
    id: item.id,
    name: item.name,
    pantry_item_id,
    reasons: item.parts.map(reasonOf),
    needed: item.total.map(roundedUp),
    to_buy: item.to_buy.map(roundedUp),
    bought: item.bought.map(({ by, amount, unit }) => ({ amount, unit, by_name: by.name })),
    enough: item.enough,
    kept: item.kept,
    put_away: put_away && doneBy(put_away),
    ticked: tick === undefined ? null : doneBy(tick),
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
  const listed = new Set(items.map(({ name }) => nameKey(name)))

  return {
    list: {
      name: list.name,
      url: `${setting.address}/lists/${encodeURIComponent(list.id)}`,
      read_at: list.read_at,
      trouble: setting.trouble,
      gone: list.gone_at !== null,
      seen: list.seen,
      items: items.map((item) => asShoppingItem(item, pantry_ids.get(item.thing_id) ?? null)),
      ticked_before: (await tickedBefore(db, event_id)).filter((name) => !listed.has(nameKey(name))),
    },
    buying_for,
  }
}
