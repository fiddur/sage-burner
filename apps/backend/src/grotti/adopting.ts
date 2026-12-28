import { and, eq, inArray, isNull } from 'drizzle-orm'

import type { Transaction } from '../db/index.ts'
import type { HeldCount } from '../db/schema.ts'
import type { GrottiPantry, GrottiStock, GrottiThing } from './answers.ts'
import type { Bringing } from './bringing.ts'

import { pantryItem, pantryItemPlace, pantryPlace } from '../db/schema.ts'
import { itemsToBring } from './bringing.ts'
import { applyPlaces, applyThingsIn, isCalled, linkItem, nameKey, placesByGrotti } from './copy.ts'
import { lastDone, totalsOf } from './counts.ts'
import { linkPlaces } from './move.ts'

const saysSomething = ({ stock }: GrottiThing): boolean =>
  stock.some(({ level, place_id }) => place_id !== null || level !== 'not_counted')

const thingsByName = (things: readonly GrottiThing[]): ReadonlyMap<string, GrottiThing> =>
  new Map([
    ...things.flatMap((thing) => thing.other_names.map((name) => [nameKey(name), thing] as const)),
    ...things.map((thing) => [nameKey(thing.name), thing] as const),
  ])

const PARENTHESES = /\s*\(([^()]*)\)/gu

const namesWithin = (name: string): string[] => {
  const inside = [...name.matchAll(PARENTHESES)].map(([, text = '']) => text)

  return inside.length === 0 ? [] : [name.replaceAll(PARENTHESES, ''), ...inside]
}

const hasAll =
  (names: readonly string[]) =>
  ({ name, other_names }: GrottiThing): boolean => {
    const known = new Set([name, ...other_names].map(nameKey))

    return names.length > 0 && names.every((one) => known.has(nameKey(one)))
  }

const callAsThere = (tx: Transaction, all: readonly GrottiThing[]) => {
  const things = all.filter(({ removed }) => !removed)
  const items = tx.select().from(pantryItem).where(isNull(pantryItem.grotti_thing_id)).all()

  for (const { id, name, withdrawn_at } of items) {
    const [same, ...others] = things.filter(hasAll(namesWithin(name)))
    if (withdrawn_at !== null || same === undefined || others.length > 0) continue
    if (things.some(hasAll([name]))) continue

    const taken = new Set(
      tx
        .select({ name: pantryItem.name })
        .from(pantryItem)
        .where(isNull(pantryItem.grotti_thing_id))
        .all()
        .map((one) => nameKey(one.name)),
    )
    const free = [same.name, ...same.other_names].find((one) => !taken.has(nameKey(one)))
    if (free !== undefined) tx.update(pantryItem).set({ name: free }).where(eq(pantryItem.id, id)).run()
  }
}

interface Match {
  item: Bringing
  thing: GrottiThing
  was_linked: boolean
}

const isOnlyHere = ({ rooms, stock_level }: Bringing, { stock }: GrottiThing): boolean =>
  stock.length === 0 && (rooms.length > 0 || stock_level !== null)

const matchesIn = (items: readonly Bringing[], all: readonly GrottiThing[]): Match[] => {
  const things = all.filter(({ removed }) => !removed)
  const named = thingsByName(things)

  return items.flatMap((item): Match[] => {
    const was_linked = item.grotti_thing_id !== null
    const same = things.find((thing) => isCalled(thing, item.grotti_thing_id ?? item.id))
    if (same !== undefined && was_linked) {
      return isOnlyHere(item, same) ? [] : [{ item, thing: same, was_linked }]
    }

    const thing = same ?? named.get(nameKey(item.name))

    return thing === undefined || !saysSomething(thing) ? [] : [{ item, thing, was_linked: false }]
  })
}

const time = (at: string | undefined): number => (at === undefined ? 0 : Date.parse(at))

const lastIn = (stock: readonly GrottiStock[]): number =>
  Math.max(0, ...stock.map((row) => time(lastDone(row)?.at)))

const countedAt = ({ counted_at, created_at }: Bringing): number => time(counted_at ?? created_at)

const isNewerHere = ({ item, thing: { stock }, was_linked }: Match): boolean => {
  if (item.stock_level === null || (was_linked && item.counts.length > 0)) return false

  const counted = stock.filter(({ level }) => level !== 'not_counted')
  if (counted.length === 0 && !was_linked) return true

  return counted.length < 2 && countedAt(item) > lastIn(counted.length === 0 ? stock : counted)
}

const rowsToCount = (
  { rooms, stock_level }: Bringing,
  { stock }: GrottiThing,
  places: ReadonlyMap<string, string>,
): GrottiStock[] => {
  const counted = stock.filter(({ level }) => level !== 'not_counted')
  if (counted.length > 0) return counted

  const placed = stock.filter(({ place_id }) => place_id !== null)
  if (stock_level === 'out') return placed

  const same = placed.find(({ place_id }) =>
    rooms.some((room) => place_id !== null && room.place_id === places.get(place_id)),
  )

  return [same ?? placed.at(0)].flatMap((row) => (row === undefined ? [] : [row]))
}

const amountsOf = ({ counts, stock_amount, unit }: Bringing): HeldCount['amounts'] =>
  stock_amount === null ? counts.flatMap(({ amounts }) => amounts) : [{ amount: stock_amount, unit }]

const keepCount = (
  tx: Transaction,
  item_id: string,
  { item, thing }: Match,
  places: ReadonlyMap<string, string>,
) => {
  const { counted_by, counted_by_name, counted_by_said, stock_level } = item
  const held = tx.select().from(pantryItem).where(eq(pantryItem.id, item_id)).get()
  if (held === undefined) return

  const rows = rowsToCount(item, thing, places)
  const at = new Date(Math.max(countedAt(item), lastIn(rows) + 1)).toISOString()
  const ours = rows.map(({ place_id }): HeldCount => ({
    place_id: place_id === null ? null : (places.get(place_id) ?? null),
    level: stock_level,
    amounts: stock_level === 'some' ? amountsOf(item) : [],
    by_name: counted_by_name ?? counted_by_said,
    at,
  }))
  for (const { place_id, spot } of rows) {
    const room_id = place_id === null ? undefined : places.get(place_id)
    if (room_id === undefined) continue
    tx.insert(pantryItemPlace).values({ item_id, place_id: room_id, spot }).onConflictDoNothing().run()
  }

  const hasLoose = thing.stock.some(({ place_id }) => place_id === null)
  const theirs = held.counts.filter(
    ({ place_id }) => (place_id !== null || hasLoose) && !ours.some((one) => one.place_id === place_id),
  )
  const counts = [...ours, ...theirs]

  tx.update(pantryItem)
    .set({ counts, ...totalsOf(counts, held.unit), counted_by, counted_by_said, counted_at: at })
    .where(eq(pantryItem.id, item_id))
    .run()
}

const keepRooms = (tx: Transaction, item_id: string, { item, thing }: Match) => {
  const isPlacedThere = thing.stock.some(({ place_id }) => place_id !== null)

  for (const { place_id, spot } of item.rooms) {
    if (!isPlacedThere) {
      tx.insert(pantryItemPlace).values({ item_id, place_id, spot }).onConflictDoNothing().run()
    }
    tx.update(pantryItemPlace)
      .set({ spot })
      .where(
        and(
          eq(pantryItemPlace.item_id, item_id),
          eq(pantryItemPlace.place_id, place_id),
          eq(pantryItemPlace.spot, ''),
        ),
      )
      .run()
  }
}

const keepWhatIsOnlyHere = (
  tx: Transaction,
  thing: GrottiThing,
  matches: readonly Match[],
  places: ReadonlyMap<string, string>,
) => {
  const held = tx.select().from(pantryItem).where(eq(pantryItem.grotti_thing_id, thing.id)).get()
  if (held === undefined) return

  const unknown = matches.filter(({ was_linked }) => !was_linked)
  const note = unknown.map(({ item }) => item.note).find((said) => said !== '')
  if (held.note === '' && note !== undefined) {
    tx.update(pantryItem).set({ note }).where(eq(pantryItem.id, held.id)).run()
  }

  for (const match of unknown) keepRooms(tx, held.id, match)

  const newest = matches
    .filter(isNewerHere)
    .toSorted((one, other) => countedAt(one.item) - countedAt(other.item))
    .at(-1)
  if (newest !== undefined) keepCount(tx, held.id, newest, places)
}

const removeUnused = (tx: Transaction, room_ids: readonly string[]) => {
  const used = tx
    .select({ place_id: pantryItemPlace.place_id })
    .from(pantryItemPlace)
    .innerJoin(pantryItem, eq(pantryItem.id, pantryItemPlace.item_id))
    .where(isNull(pantryItem.withdrawn_at))
    .all()
    .map(({ place_id }) => place_id)
  const unused = room_ids.filter((id) => !used.includes(id))

  tx.delete(pantryItemPlace).where(inArray(pantryItemPlace.place_id, unused)).run()
  tx.delete(pantryPlace).where(inArray(pantryPlace.id, unused)).run()
}

export const adoptCopy = (tx: Transaction, { places, things }: GrottiPantry, now: () => Date): number => {
  callAsThere(tx, things)
  const matches = matchesIn(itemsToBring(tx, isNull(pantryItem.withdrawn_at)), things)
  const matched = [...new Set(matches.map(({ thing }) => thing))]

  const { unlinked } = linkPlaces(tx, places)
  applyPlaces(tx, places)
  for (const { item, thing } of matches) linkItem(tx, item.id, thing.id, now)
  applyThingsIn(tx, matched, now)

  const roomsHere = placesByGrotti(tx)
  for (const thing of matched) {
    keepWhatIsOnlyHere(
      tx,
      thing,
      matches.filter((match) => match.thing === thing),
      roomsHere,
    )
  }
  removeUnused(
    tx,
    unlinked.map(({ id }) => id),
  )

  return matches.length
}
