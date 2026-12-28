import { and, eq, inArray, isNull } from 'drizzle-orm'

import type { Transaction } from '../db/index.ts'
import type { GrottiPantry, GrottiThing } from './answers.ts'
import type { Bringing } from './bringing.ts'

import { pantryItem, pantryItemPlace, pantryPlace } from '../db/schema.ts'
import { itemsToBring } from './bringing.ts'
import { applyPlaces, applyThingsIn, linkItem, nameKey } from './copy.ts'
import { lastDone } from './counts.ts'

const saysSomething = ({ stock }: GrottiThing): boolean =>
  stock.some(({ level, place_id }) => place_id !== null || level !== 'not_counted')

const thingsByName = (things: readonly GrottiThing[]): ReadonlyMap<string, GrottiThing> =>
  new Map(
    things
      .filter((thing) => !thing.removed && saysSomething(thing))
      .flatMap((thing) => [...thing.other_names, thing.name].map((name) => [nameKey(name), thing] as const)),
  )

const isNewerHere = ({ counted_at, created_at, stock_level }: Bringing, { stock }: GrottiThing): boolean => {
  if (stock_level === null) return false

  const counted = stock.filter(({ level }) => level !== 'not_counted')
  const [only] = stock
  if (counted.length === 0) return true
  if (only === undefined || stock.length > 1 || only.place_id === null) return false

  return Date.parse(counted_at ?? created_at) > Date.parse(lastDone(only)?.at ?? '')
}

const keepWhatIsOnlyHere = (tx: Transaction, item: Bringing, thing: GrottiThing) => {
  const { counted_at, counted_by, counted_by_said, note, stock_amount, stock_level } = item
  const fields = {
    ...(thing.note === '' && note !== '' ? { note } : {}),
    ...(isNewerHere(item, thing)
      ? { counts: [], counted_at, counted_by, counted_by_said, stock_amount, stock_level }
      : {}),
  }
  if (Object.keys(fields).length > 0) {
    tx.update(pantryItem).set(fields).where(eq(pantryItem.id, item.id)).run()
  }

  if (thing.stock.some(({ place_id }) => place_id !== null)) return
  for (const { place_id, spot } of item.rooms) {
    tx.insert(pantryItemPlace).values({ item_id: item.id, place_id, spot }).onConflictDoNothing().run()
  }
}

const removeEmptied = (tx: Transaction, room_ids: ReadonlySet<string>) => {
  const used = tx
    .select({ place_id: pantryItemPlace.place_id })
    .from(pantryItemPlace)
    .innerJoin(pantryItem, eq(pantryItem.id, pantryItemPlace.item_id))
    .where(isNull(pantryItem.withdrawn_at))
    .all()
    .map(({ place_id }) => place_id)
  const emptied = tx
    .select({ id: pantryPlace.id })
    .from(pantryPlace)
    .where(and(isNull(pantryPlace.grotti_place_id), inArray(pantryPlace.id, [...room_ids])))
    .all()
    .map(({ id }) => id)
    .filter((id) => !used.includes(id))

  tx.delete(pantryItemPlace).where(inArray(pantryItemPlace.place_id, emptied)).run()
  tx.delete(pantryPlace).where(inArray(pantryPlace.id, emptied)).run()
}

export const adoptCopy = (tx: Transaction, { places, things }: GrottiPantry, now: () => Date): number => {
  const named = thingsByName(things)
  const matched = itemsToBring(
    tx,
    and(isNull(pantryItem.withdrawn_at), isNull(pantryItem.grotti_thing_id)),
  ).flatMap((item) => {
    const thing = named.get(nameKey(item.name))

    return thing === undefined ? [] : [{ item, thing }]
  })

  applyPlaces(tx, places)
  for (const { item, thing } of matched) linkItem(tx, item.id, thing.id, now)
  applyThingsIn(tx, [...new Set(matched.map(({ thing }) => thing))], now)
  for (const { item, thing } of matched) {
    const linked = tx.select().from(pantryItem).where(eq(pantryItem.id, item.id)).get()
    if (linked?.grotti_thing_id === thing.id) keepWhatIsOnlyHere(tx, item, thing)
  }
  removeEmptied(tx, new Set(matched.flatMap(({ item }) => item.rooms.map(({ place_id }) => place_id))))

  return matched.length
}
