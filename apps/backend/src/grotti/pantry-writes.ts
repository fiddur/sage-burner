import type { PantryCreate, PantryPlacement, PantryStock } from '@sage-burner/shared'

import { summedIn } from '@sage-burner/shared'
import { eq, inArray } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { HeldCount } from '../db/schema.ts'
import type { GrottiStock, GrottiThing, GrottiWritten } from './answers.ts'
import type { ActingFor, Answer, Counting, Refusal } from './api.ts'
import type { GrottiWork } from './sync.ts'

import { pantryItem, pantryItemPlace, pantryPlace } from '../db/schema.ts'
import { bringStock, bringThings, itemsToBring, thingsIn } from './bringing.ts'
import { applyThings, applyThingsIn, itemsOf, linkItem, takeOutOfPlace } from './copy.ts'
import { totalsOf } from './counts.ts'
import { COUNT_FIRST } from './refusal.ts'

export interface PantryWriting extends GrottiWork {
  by: ActingFor
}

type Done = Refusal | { ok: true }

type Written = Refusal | { ok: true; item_id: string }

const NOT_FOUND: Refusal = { ok: false, why: 'refused', status: 404, code: 'not_found' }

const CANNOT_BE_SAID: Refusal = { ok: false, why: 'refused', status: 409, code: COUNT_FIRST }

const UNREADABLE: Refusal = { ok: false, why: 'unreachable' }

const isGone = (refusal: Refusal): boolean =>
  refusal.why === 'refused' && (refusal.status === 404 || refusal.status === 410)

const itemNow = (db: Database, item_id: string) => {
  const item = db.select().from(pantryItem).where(eq(pantryItem.id, item_id)).get()
  if (item === undefined) return undefined

  const placings = db
    .select({
      place_id: pantryItemPlace.place_id,
      spot: pantryItemPlace.spot,
      grotti_place_id: pantryPlace.grotti_place_id,
    })
    .from(pantryItemPlace)
    .innerJoin(pantryPlace, eq(pantryPlace.id, pantryItemPlace.place_id))
    .where(eq(pantryItemPlace.item_id, item_id))
    .all()

  return { ...item, placings }
}

const grottiPlaceOf = (db: Database, place_id: string): string | undefined =>
  db.select().from(pantryPlace).where(eq(pantryPlace.id, place_id)).get()?.grotti_place_id ?? undefined

const taken = async ({ db, now }: PantryWriting, asked: Promise<Answer<GrottiWritten>>): Promise<Done> => {
  const answer = await asked
  if (!answer.ok) return answer
  applyThings(db, thingsIn(answer.value), now)

  return { ok: true }
}

const itemFor = (db: Database, { id, also_ids }: GrottiThing): Written => {
  const item = db
    .select({ id: pantryItem.id })
    .from(pantryItem)
    .where(inArray(pantryItem.grotti_thing_id, [id, ...also_ids]))
    .get()

  return item === undefined ? NOT_FOUND : { ok: true, item_id: item.id }
}

const bring = async (writing: PantryWriting, item_id: string): Promise<Written> => {
  const { db, now, at, by } = writing
  const items = itemsToBring(db, eq(pantryItem.id, item_id))
  const answer = await bringThings(at, items, by)
  if (!answer.ok) return answer

  const [added] = answer.added
  if (added?.thing === undefined) return UNREADABLE

  const brought = await bringStock(at, added.item, added.thing)
  if (!brought.ok) return brought

  const { thing } = brought
  db.transaction((tx) => {
    linkItem(tx, item_id, thing.id, now)
    applyThingsIn(tx, [thing], now)
  })

  return itemFor(db, thing)
}

const linked = async (
  writing: PantryWriting,
  item_id: string,
): Promise<Refusal | { ok: true; item: NonNullable<ReturnType<typeof itemNow>>; thing_id: string }> => {
  const { db } = writing
  const before = itemNow(db, item_id)
  if (before === undefined || before.withdrawn_at !== null) return NOT_FOUND
  if (before.grotti_thing_id !== null) return { ok: true, item: before, thing_id: before.grotti_thing_id }

  const brought = await bring(writing, item_id)
  if (!brought.ok) return brought

  const item = itemNow(db, brought.item_id)

  return item === undefined || item.grotti_thing_id === null
    ? NOT_FOUND
    : { ok: true, item, thing_id: item.grotti_thing_id }
}

const placeToCount = (
  db: Database,
  { counts, placings }: Pick<NonNullable<ReturnType<typeof itemNow>>, 'counts' | 'placings'>,
  wanted: string | null | undefined,
): string | null | undefined => {
  if (wanted === null) return null
  if (wanted !== undefined) return grottiPlaceOf(db, wanted)

  const isLoose = counts.some(
    ({ place_id, level }) => place_id === null && (level === 'plenty' || level === 'some'),
  )
  const places = [
    ...placings.map(({ grotti_place_id }) => grotti_place_id ?? undefined),
    ...(isLoose ? [null] : []),
  ]
  if (places.length === 0) return null

  return places.length === 1 ? places[0] : undefined
}

export const countInGrotti = async (
  writing: PantryWriting,
  item_id: string,
  { level, amount, place_id: wanted }: PantryStock,
): Promise<Written | { ok: false; why: 'unknown_place' }> => {
  const found = await linked(writing, item_id)
  if (!found.ok) return found

  const { item, thing_id } = found
  const place_id = placeToCount(writing.db, item, wanted)
  if (place_id === undefined) return { ok: false, why: 'unknown_place' }

  const counting: Counting = {
    place_id,
    level: level ?? 'not_counted',
    ...(amount === null ? {} : { amount, unit: item.unit }),
  }
  const done = await taken(writing, writing.at.api.setStock(thing_id, counting, writing.by))

  return done.ok ? { ok: true, item_id: item.id } : done
}

const countAgain = (
  held: HeldCount | undefined,
  unit: string,
): Pick<Counting, 'amount' | 'level' | 'unit'> | undefined => {
  if (held === undefined || held.level === null) return { level: 'not_counted' }

  const { level, amounts } = held
  const [first, ...more] = amounts
  if (level !== 'some' || first === undefined) return { level }
  if (more.length === 0) return { level, ...first }

  const amount = summedIn(amounts, unit)

  return amount === undefined ? undefined : { level, amount, unit }
}

export const removeSpotInGrotti = async (
  { db, now, at, by }: PantryWriting,
  item_id: string,
  place_id: string,
): Promise<Done> => {
  const item = itemNow(db, item_id)
  const placing = item?.placings.find((one) => one.place_id === place_id)
  if (item === undefined || placing === undefined) return { ok: true }

  const things: GrottiThing[] = []
  if (item.withdrawn_at === null && item.grotti_thing_id !== null && placing.grotti_place_id !== null) {
    const counting: Counting = { place_id: placing.grotti_place_id, level: 'out', spot: '' }
    const answer = await at.api.setStock(item.grotti_thing_id, counting, by)
    if (!answer.ok) return answer
    things.push(...thingsIn(answer.value))
  }

  db.transaction((tx) => {
    takeOutOfPlace(tx, item_id, place_id)
    applyThingsIn(tx, things, now)
  })

  return { ok: true }
}

const isThere = (row: GrottiStock | undefined): row is GrottiStock =>
  row?.level === 'plenty' || row?.level === 'some'

export interface Putting extends PantryPlacement {
  from?: string | undefined
}

const isOutEverywhere = (
  { stock }: GrottiThing,
  placings: NonNullable<ReturnType<typeof itemNow>>['placings'],
): boolean => placings.length === 0 && stock.length > 0 && stock.every(({ level }) => level === 'out')

const whatIsMoved = (
  thing: GrottiThing,
  placings: NonNullable<ReturnType<typeof itemNow>>['placings'],
  { place_id, from }: Putting,
) => {
  const rowIn = (wanted: string | null) => thing.stock.find((one) => one.place_id === wanted)
  const listed = placings.find((one) => one.place_id === place_id)
  const left = placings.find((one) => one.place_id === from && from !== place_id)
  const row = listed && rowIn(listed.grotti_place_id)
  const isItsFirstCount =
    placings.every((one) => one.place_id === place_id) && (row === undefined || row.level === 'not_counted')
  const takes_from = left ?? (isItsFirstCount ? { grotti_place_id: null } : undefined)
  const moving = takes_from && rowIn(takes_from.grotti_place_id)

  return {
    moving: isThere(moving) ? moving : undefined,
    left: left?.place_id,
    isOut: row === undefined && (isOutEverywhere(thing, placings) || moving?.level === 'out'),
    amounts: [row, moving].flatMap((one) => one?.amounts ?? []),
  }
}

const NOTHING_TO_DO: Done = { ok: true }

const writeSpot = async (
  { db, now, at, by }: PantryWriting,
  { item_id, thing_id, isOut }: { item_id: string; thing_id: string; isOut: boolean },
  { place_id, spot }: Putting,
): Promise<Done> => {
  const item = itemNow(db, item_id)
  const grotti_place_id = grottiPlaceOf(db, place_id)
  if (item === undefined || grotti_place_id === undefined) return NOT_FOUND

  if (item.placings.some((one) => one.place_id === place_id && one.spot === spot)) return NOTHING_TO_DO

  const held = item.counts.find((one) => one.place_id === place_id)
  const count = isOut ? { level: 'out' as const } : countAgain(held, item.unit)
  if (count === undefined) return CANNOT_BE_SAID

  const answer = await at.api.setStock(thing_id, { ...count, place_id: grotti_place_id, spot }, by)
  if (!answer.ok) return answer

  db.transaction((tx) => {
    tx.insert(pantryItemPlace).values({ item_id, place_id, spot }).onConflictDoNothing().run()
    applyThingsIn(tx, thingsIn(answer.value), now)
  })

  return { ok: true }
}

export const putSpotInGrotti = async (
  writing: PantryWriting,
  item_id: string,
  putting: Putting,
): Promise<Written> => {
  const { db, now, at, by } = writing
  const found = await linked(writing, item_id)
  if (!found.ok) return found

  const { item, thing_id } = found
  const to_place_id = grottiPlaceOf(db, putting.place_id)
  if (to_place_id === undefined) return NOT_FOUND

  const thing = await at.api.thing(thing_id)
  if (!thing.ok) return thing
  applyThings(db, [thing.value], now)
  if (thing.value.removed) return NOT_FOUND

  const { moving, left, isOut, amounts } = whatIsMoved(
    thing.value,
    itemNow(db, item.id)?.placings ?? [],
    putting,
  )

  const write = () => writeSpot(writing, { item_id: item.id, thing_id, isOut }, putting)
  const move = async () =>
    moving === undefined
      ? NOTHING_TO_DO
      : await taken(writing, at.api.moveStock(thing_id, { from_place_id: moving.place_id, to_place_id }, by))
  const leave = async () =>
    left === undefined ? NOTHING_TO_DO : await removeSpotInGrotti(writing, item.id, left)

  const isOneAmount = amounts.length < 2 || summedIn(amounts, item.unit) !== undefined
  for (const step of isOneAmount ? [move, write, leave] : [write, move, leave]) {
    const done = await step()
    if (!done.ok) return done
  }

  return { ok: true, item_id: item.id }
}

export const putInPlaces = async (
  writing: PantryWriting,
  item_id: string,
  placements: readonly PantryPlacement[],
): Promise<Written> => {
  let written: Written = { ok: true, item_id }

  for (const placement of placements) {
    written = await putSpotInGrotti(writing, item_id, placement)
    if (!written.ok) return written
  }

  return written
}

export const addToGrotti = async (
  writing: PantryWriting,
  id: string,
  { name, note, kind, unit }: Pick<PantryCreate, 'kind' | 'name' | 'note' | 'unit'>,
): Promise<Written> => {
  const { db, now, at, by } = writing
  const answer = await at.api.addThings(at.household_id, [{ id, name, note }], by)
  if (!answer.ok) return answer

  const [thing] = thingsIn(answer.value)
  if (thing === undefined) return UNREADABLE

  db.transaction((tx) => {
    const known = itemsOf(tx, thing)
    if (known.length === 0) {
      const created_at = now().toISOString()
      tx.insert(pantryItem)
        .values({ id, name, note, kind, unit, grotti_thing_id: thing.id, created_at })
        .run()
    }
    applyThingsIn(tx, [thing], now)

    for (const item of itemsOf(tx, thing).filter(({ unchecked }) => unchecked)) {
      tx.update(pantryItem)
        .set({ kind, unit, unchecked: false, ...totalsOf(item.counts, unit) })
        .where(eq(pantryItem.id, item.id))
        .run()
    }
  })

  return itemFor(db, thing)
}

export const updateInGrotti = async (
  writing: PantryWriting,
  item_id: string,
  wanted: { name?: string | undefined; note?: string | undefined },
): Promise<Written> => {
  const found = await linked(writing, item_id)
  if (!found.ok) return found

  const { item, thing_id } = found
  const fields = {
    ...(wanted.name === undefined || wanted.name === item.name ? {} : { name: wanted.name }),
    ...(wanted.note === undefined || wanted.note === item.note ? {} : { note: wanted.note }),
  }

  if (Object.keys(fields).length > 0) {
    const done = await taken(writing, writing.at.api.updateThing(thing_id, fields, writing.by))
    if (!done.ok) return done
  }

  return { ok: true, item_id: item.id }
}

const withdrawHere = ({ db, now }: PantryWriting, item_id: string) => {
  db.update(pantryItem).set({ withdrawn_at: now().toISOString() }).where(eq(pantryItem.id, item_id)).run()
}

export const removeInGrotti = async (writing: PantryWriting, item_id: string): Promise<Done> => {
  const thing_id = itemNow(writing.db, item_id)?.grotti_thing_id ?? null

  if (thing_id !== null) {
    const done = await taken(writing, writing.at.api.removeThing(thing_id, writing.by))
    if (done.ok || !isGone(done)) return done
  }
  withdrawHere(writing, item_id)

  return { ok: true }
}

export const restoreInGrotti = async (writing: PantryWriting, item_id: string): Promise<Written> => {
  const thing_id = itemNow(writing.db, item_id)?.grotti_thing_id ?? null

  if (thing_id !== null) {
    const done = await taken(writing, writing.at.api.restoreThing(thing_id, writing.by))
    if (done.ok) return { ok: true, item_id }
    if (!isGone(done)) return done
  }

  return await bring(writing, item_id)
}
