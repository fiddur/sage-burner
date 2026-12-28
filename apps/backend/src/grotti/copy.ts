import { converted, MAX_UNIT } from '@sage-burner/shared'
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'

import type { Database, Transaction } from '../db/index.ts'
import type { HeldCount } from '../db/schema.ts'
import type { GrottiPantry, GrottiPlace, GrottiStock, GrottiThing } from './answers.ts'

import {
  mealIngredient,
  pantryHeart,
  pantryItem,
  pantryItemAllergy,
  pantryItemPlace,
  pantryPlace,
} from '../db/schema.ts'
import { heldCount, totalsOf } from './counts.ts'

type Item = typeof pantryItem.$inferSelect

export const nameKey = (name: string): string =>
  name.normalize('NFC').trim().replaceAll(/\s+/gu, ' ').toLowerCase()

export const placeName = ({ name, room }: Pick<GrottiPlace, 'name' | 'room'>): string =>
  nameKey(room) === '' || nameKey(room) === nameKey(name) ? name : `${room}, ${name}`

export const isCalled = ({ id, also_ids }: GrottiThing, wanted: string): boolean =>
  id === wanted || also_ids.includes(wanted)

const freeName = (tx: Transaction, name: string, except: string, tries = 1): string => {
  const wanted = tries === 1 ? name : `${name} (${tries})`
  const taken = tx
    .select({ id: pantryItem.id })
    .from(pantryItem)
    .where(
      and(
        isNull(pantryItem.grotti_thing_id),
        ne(pantryItem.id, except),
        sql`lower(trim(${pantryItem.name})) = lower(trim(${wanted}))`,
      ),
    )
    .limit(1)
    .all()

  return taken.length === 0 ? wanted : freeName(tx, name, except, tries + 1)
}

const moveIngredients = (tx: Transaction, from: Item, into: Item) => {
  const lines = tx.select().from(mealIngredient).where(eq(mealIngredient.pantry_item_id, from.id)).all()

  for (const { id, amount, unit: own_unit } of lines) {
    const unit = own_unit ?? from.unit
    const there = amount === null ? null : converted({ amount, unit }, into.unit)

    tx.update(mealIngredient)
      .set({ pantry_item_id: into.id, ...(there === undefined ? { unit } : { amount: there, unit: null }) })
      .where(eq(mealIngredient.id, id))
      .run()
  }
}

export const describeItem = (
  tx: Transaction,
  item: Item,
  { kind, unit = item.unit }: { kind?: Item['kind'] | undefined; unit?: string | undefined },
) => {
  moveIngredients(tx, item, { ...item, unit })

  tx.update(pantryItem)
    .set({ kind, unit, unchecked: false, ...(item.counts.length === 0 ? {} : totalsOf(item.counts, unit)) })
    .where(eq(pantryItem.id, item.id))
    .run()
}

const moveWhatPointsAt = (tx: Transaction, from: Item, into: Item) => {
  moveIngredients(tx, from, into)

  for (const table of [pantryHeart, pantryItemAllergy] as const) {
    const rows = tx.select().from(table).where(eq(table.item_id, from.id)).all()

    for (const row of rows) {
      tx.insert(table)
        .values({ ...row, item_id: into.id })
        .onConflictDoNothing()
        .run()
    }
    tx.delete(table).where(eq(table.item_id, from.id)).run()
  }
}

const carryNeedMore = (tx: Transaction, from: Item, into_id: string): { isOnItsList: boolean } => {
  const { need_more_by, need_more_at, need_more_list_id, need_more_item_id } = from
  const into = tx
    .select({ at: pantryItem.need_more_at, on_list: pantryItem.need_more_item_id })
    .from(pantryItem)
    .where(eq(pantryItem.id, into_id))
    .get()
  if (need_more_at === null || into === undefined || into.at !== null) return { isOnItsList: false }

  const isOnItsList = into.on_list === null
  tx.update(pantryItem)
    .set({ need_more_by, need_more_at, ...(isOnItsList ? { need_more_list_id, need_more_item_id } : {}) })
    .where(eq(pantryItem.id, into_id))
    .run()

  return { isOnItsList }
}

export const mergeInto = (tx: Transaction, from: Item, into: Item, now: () => Date) => {
  moveWhatPointsAt(tx, from, into)
  const { isOnItsList } = carryNeedMore(tx, from, into.id)
  tx.delete(pantryItemPlace).where(eq(pantryItemPlace.item_id, from.id)).run()

  tx.update(pantryItem)
    .set({
      name: freeName(tx, from.name, from.id),
      grotti_thing_id: null,
      grotti_seq: 0,
      need_more_by: null,
      need_more_at: null,
      ...(isOnItsList ? { need_more_list_id: null, need_more_item_id: null } : {}),
      withdrawn_at: from.withdrawn_at ?? now().toISOString(),
    })
    .where(eq(pantryItem.id, from.id))
    .run()
}

const byAge = [asc(pantryItem.created_at), asc(pantryItem.id)] as const

export const itemsOf = (tx: Transaction, thing: GrottiThing): Item[] => {
  const ids = [thing.id, ...thing.also_ids]
  const known = tx
    .select()
    .from(pantryItem)
    .where(
      or(
        inArray(pantryItem.grotti_thing_id, ids),
        and(isNull(pantryItem.grotti_thing_id), inArray(pantryItem.id, ids)),
      ),
    )
    .orderBy(...byAge)
    .all()
  if (known.length > 0) return known

  const names = new Set([thing.name, ...thing.other_names].map(nameKey))

  return tx
    .select()
    .from(pantryItem)
    .where(isNull(pantryItem.grotti_thing_id))
    .orderBy(...byAge)
    .all()
    .filter(({ name }) => names.has(nameKey(name)))
}

export const linkItem = (tx: Transaction, item_id: string, thing_id: string, now: () => Date) => {
  const [item, linked] = [eq(pantryItem.id, item_id), eq(pantryItem.grotti_thing_id, thing_id)].map((where) =>
    tx.select().from(pantryItem).where(where).get(),
  )
  if (item === undefined || linked?.id === item.id) return

  if (linked === undefined) {
    tx.update(pantryItem)
      .set({ grotti_thing_id: thing_id, grotti_seq: 0 })
      .where(eq(pantryItem.id, item_id))
      .run()
  } else {
    mergeInto(tx, item, linked, now)
  }
}

const newItem = (tx: Transaction, thing: GrottiThing, now: () => Date): Item => {
  const unit =
    thing.stock
      .flatMap(({ amounts }) => amounts)
      .at(0)
      ?.unit.trim() ?? ''

  return tx
    .insert(pantryItem)
    .values({
      id: randomUUID(),
      kind: 'staple',
      name: thing.name,
      unit: unit === '' || unit.length > MAX_UNIT ? 'pcs' : unit,
      unchecked: true,
      grotti_thing_id: thing.id,
      created_at: now().toISOString(),
    })
    .returning()
    .get()
}

const saysItIsNotThere = ({ level, spot }: GrottiStock): boolean => level === 'out' && spot.trim() === ''

const listedIn = (tx: Transaction, items: readonly Item[]): ReadonlySet<string> =>
  new Set(
    tx
      .select({ place_id: pantryItemPlace.place_id })
      .from(pantryItemPlace)
      .where(
        inArray(
          pantryItemPlace.item_id,
          items.map(({ id }) => id),
        ),
      )
      .all()
      .map(({ place_id }) => place_id),
  )

export const placesByGrotti = (tx: Transaction): ReadonlyMap<string, string> =>
  new Map(
    tx
      .select({ id: pantryPlace.id, grotti_place_id: pantryPlace.grotti_place_id })
      .from(pantryPlace)
      .all()
      .flatMap(({ id, grotti_place_id }) => (grotti_place_id === null ? [] : [[grotti_place_id, id]])),
  )

const stockHere = (
  thing: GrottiThing,
  places: ReadonlyMap<string, string>,
  listed: ReadonlySet<string>,
): { place_id: string | null; row: GrottiStock }[] => {
  const rows = thing.stock.map((row) => ({
    row,
    place_id: row.place_id === null ? null : (places.get(row.place_id) ?? null),
  }))
  const here = rows.filter(
    ({ row, place_id }) =>
      row.place_id === null || !saysItIsNotThere(row) || (place_id !== null && listed.has(place_id)),
  )

  return here.length > 0 ? here : rows.slice(0, 1).map(({ row }) => ({ row, place_id: null }))
}

const applyThing = (
  tx: Transaction,
  thing: GrottiThing,
  places: ReadonlyMap<string, string>,
  now: () => Date,
) => {
  const found = itemsOf(tx, thing)
  if (found.length === 0 && thing.removed) return

  const into =
    found.find((item) => item.grotti_thing_id === thing.id) ??
    found.find((item) => item.withdrawn_at === null) ??
    found.at(0) ??
    newItem(tx, thing, now)
  const listed = listedIn(tx, [into, ...found])

  for (const from of found.filter(({ id }) => id !== into.id)) mergeInto(tx, from, into, now)

  if (into.grotti_thing_id !== null && isCalled(thing, into.grotti_thing_id) && thing.seq < into.grotti_seq) {
    return
  }

  const stock = stockHere(thing, places, listed)
  const counts = stock.map(({ row, place_id }) => heldCount(row, place_id))

  tx.update(pantryItem)
    .set({
      grotti_thing_id: thing.id,
      grotti_seq: thing.seq,
      name: thing.name,
      note: thing.note,
      withdrawn_at: thing.removed ? (into.withdrawn_at ?? now().toISOString()) : null,
      counts,
      ...totalsOf(counts, into.unit),
    })
    .where(eq(pantryItem.id, into.id))
    .run()

  tx.delete(pantryItemPlace).where(eq(pantryItemPlace.item_id, into.id)).run()
  for (const { row, place_id } of stock) {
    if (place_id !== null) {
      tx.insert(pantryItemPlace).values({ item_id: into.id, place_id, spot: row.spot }).run()
    }
  }
}

export const applyThingsIn = (tx: Transaction, things: readonly GrottiThing[], now: () => Date) => {
  const places = placesByGrotti(tx)
  for (const thing of things) applyThing(tx, thing, places, now)
}

export const applyThings = (db: Database, things: readonly GrottiThing[], now: () => Date): void =>
  db.transaction((tx) => applyThingsIn(tx, things, now))

export const applyPlaces = (tx: Transaction, places: readonly GrottiPlace[]) => {
  const placesNow = () =>
    tx.select().from(pantryPlace).orderBy(asc(pantryPlace.order), asc(pantryPlace.id)).all()

  for (const [order, place] of places.entries()) {
    const name = placeName(place)
    const held = placesNow()
    const here =
      held.find((one) => one.grotti_place_id === place.id) ??
      held.find((one) => one.grotti_place_id === null && nameKey(one.name) === nameKey(name))
    const fields = { name, order, grotti_place_id: place.id }

    if (here === undefined) {
      tx.insert(pantryPlace)
        .values({ id: randomUUID(), ...fields })
        .run()
    } else {
      tx.update(pantryPlace).set(fields).where(eq(pantryPlace.id, here.id)).run()
    }
  }

  const ownPlaces = placesNow().filter((one) => one.grotti_place_id === null)
  for (const [at, { id }] of ownPlaces.entries()) {
    tx.update(pantryPlace)
      .set({ order: places.length + at })
      .where(eq(pantryPlace.id, id))
      .run()
  }
}

const removeLostPlaces = (tx: Transaction, places: readonly GrottiPlace[]) => {
  const lost = tx
    .select({ id: pantryPlace.id })
    .from(pantryPlace)
    .where(
      and(
        isNotNull(pantryPlace.grotti_place_id),
        notInArray(
          pantryPlace.grotti_place_id,
          places.map(({ id }) => id),
        ),
      ),
    )
    .all()
    .map(({ id }) => id)

  tx.delete(pantryItemPlace).where(inArray(pantryItemPlace.place_id, lost)).run()
  tx.delete(pantryPlace).where(inArray(pantryPlace.id, lost)).run()
}

const withdrawLostItems = (tx: Transaction, { things, seen }: GrottiPantry, now: () => Date) => {
  const there = new Set(things.flatMap(({ id, also_ids }) => [id, ...also_ids]))
  const linked = tx
    .select({
      id: pantryItem.id,
      grotti_thing_id: pantryItem.grotti_thing_id,
      grotti_seq: pantryItem.grotti_seq,
    })
    .from(pantryItem)
    .where(and(isNotNull(pantryItem.grotti_thing_id), isNull(pantryItem.withdrawn_at)))
    .all()

  for (const { id, grotti_thing_id, grotti_seq } of linked) {
    if (grotti_thing_id !== null && !there.has(grotti_thing_id) && grotti_seq <= seen) {
      tx.update(pantryItem).set({ withdrawn_at: now().toISOString() }).where(eq(pantryItem.id, id)).run()
    }
  }
}

export const applyPantryIn = (tx: Transaction, pantry: GrottiPantry, now: () => Date) => {
  applyPlaces(tx, pantry.places)
  applyThingsIn(tx, pantry.things, now)
  withdrawLostItems(tx, pantry, now)
  removeLostPlaces(tx, pantry.places)
}

export const applyPantry = (db: Database, pantry: GrottiPantry, now: () => Date): void =>
  db.transaction((tx) => applyPantryIn(tx, pantry, now))

export const takeOutOfPlace = (tx: Transaction, item_id: string, place_id: string) => {
  tx.delete(pantryItemPlace)
    .where(and(eq(pantryItemPlace.item_id, item_id), eq(pantryItemPlace.place_id, place_id)))
    .run()

  const item = tx
    .select({ counts: pantryItem.counts, unit: pantryItem.unit })
    .from(pantryItem)
    .where(eq(pantryItem.id, item_id))
    .get()
  const counts: HeldCount[] = item?.counts.filter((count) => count.place_id !== place_id) ?? []

  tx.update(pantryItem)
    .set({ counts, ...totalsOf(counts, item?.unit ?? '') })
    .where(eq(pantryItem.id, item_id))
    .run()
}
