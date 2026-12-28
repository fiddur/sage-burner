import { asc, eq, isNull } from 'drizzle-orm'

import type { Transaction } from '../db/index.ts'
import type { GrottiHousehold, GrottiPantry, GrottiPlace } from './answers.ts'
import type { Refusal } from './api.ts'
import type { Bringing } from './bringing.ts'
import type { GrottiWork } from './sync.ts'

import { pantryItem, pantryItemPlace, pantryPlace } from '../db/schema.ts'
import { bringStock, bringThings, itemsToBring, printOf } from './bringing.ts'
import { applyPantryIn, linkItem, nameKey, placeName } from './copy.ts'
import { highestSeenIn, saveSetting } from './sync.ts'

export interface Moving extends GrottiWork {
  report: (done: number, total: number) => void
}

interface Failed {
  ok: false
  problem: string
}

type Moved = Failed | { ok: true }

const failed = (problem: string): Failed => ({ ok: false, problem })

const failedAt = (refusal: Refusal, doing: string): Failed => {
  if (refusal.why === 'refused') {
    return failed(`Grotti said no while ${doing} (${refusal.status} ${refusal.code}).`)
  }

  return refusal.why === 'stopped'
    ? failed('Grotti has ended the connection. Connect it again, and then the move can go on.')
    : failed(`Grotti could not be reached while ${doing}. Nothing is lost. Try again in a while.`)
}

const notAllowed = (names: readonly string[]): Failed =>
  failed(
    `Only somebody who runs the household in Grotti can add rooms. Add these there, or connect as somebody who runs it: ${names.join(', ')}.`,
  )

const linkPlace = (db: Pick<Transaction, 'update'>, id: string, grotti_place_id: string) =>
  db.update(pantryPlace).set({ grotti_place_id }).where(eq(pantryPlace.id, id)).run()

interface Room {
  id: string
  name: string
}

const linkPlaces = (
  tx: Transaction,
  places: readonly GrottiPlace[],
): { linked: Room[]; unlinked: Room[] } => {
  const rooms = tx.select().from(pantryPlace).orderBy(asc(pantryPlace.order), asc(pantryPlace.id)).all()
  const taken = new Set(rooms.map(({ grotti_place_id }) => grotti_place_id))
  const linked: Room[] = []

  for (const room of rooms) {
    const isLinked = places.some(({ id }) => id === room.grotti_place_id)
    const same = places.find(
      (place) => !taken.has(place.id) && nameKey(placeName(place)) === nameKey(room.name),
    )
    if (!isLinked && same !== undefined) {
      linkPlace(tx, room.id, same.id)
      taken.add(same.id)
    }
    if (isLinked || same !== undefined) linked.push(room)
  }

  return { linked, unlinked: rooms.filter((room) => !linked.includes(room)) }
}

const movePlaces = async (moving: Moving, step: () => void): Promise<Moved> => {
  const { db, at } = moving
  const answer = await at.api.household(at.household_id)
  if (!answer.ok) return failedAt(answer, 'reading the household')

  const missing = db.transaction((tx) => linkPlaces(tx, answer.value.places))
  for (const _ of missing.linked) step()

  return await addPlaces(moving, answer.value, missing.unlinked, step)
}

const addPlaces = async (
  moving: Moving,
  household: GrottiHousehold,
  missing: readonly Room[],
  step: () => void,
): Promise<Moved> => {
  const [first, ...rest] = missing
  if (first === undefined) return { ok: true }

  const answer = await moving.at.api.addPlace(moving.at.household_id, first.name)
  if (!answer.ok) {
    return answer.why === 'refused' && answer.status === 403
      ? notAllowed(missing.map(({ name }) => name))
      : failedAt(answer, `adding the room ${first.name}`)
  }

  const added = answer.value.places.find(
    (place) =>
      !household.places.some(({ id }) => id === place.id) &&
      nameKey(placeName(place)) === nameKey(first.name),
  )
  if (added === undefined) return failed(`Grotti did not add the room ${first.name}.`)
  linkPlace(moving.db, first.id, added.id)
  step()

  return await addPlaces(moving, answer.value, rest, step)
}

interface Sent {
  print: string
  thing_id: string
  places: string[]
}

const AT_ONCE = 100

const inBatches = <T>(all: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(all.length / AT_ONCE) }, (_, at) =>
    all.slice(at * AT_ONCE, (at + 1) * AT_ONCE),
  )

const sampleOf = (items: readonly Bringing[]): string => {
  const [first, ...rest] = items.map(({ name }) => name)

  return rest.length === 0 ? (first ?? 'nothing') : `${first} and ${rest.length} more`
}

const moveItems = async (
  { db, now, at }: Moving,
  items: readonly Bringing[],
  sent: Map<string, Sent>,
  step: () => void,
): Promise<Moved> => {
  for (const batch of inBatches(items)) {
    const answer = await bringThings(at, batch)
    if (!answer.ok) return failedAt(answer, `adding ${sampleOf(batch)}`)

    for (const { item, thing } of answer.added) {
      if (thing === undefined) return failed(`Grotti did not say what became of ${item.name}.`)

      if (item.counts.length === 0 && thing.note === '' && item.note !== '') {
        const noted = await at.api.updateThing(thing.id, { note: item.note })
        if (!noted.ok) return failedAt(noted, `writing the note of ${item.name}`)
      }

      const brought = await bringStock(at, item, thing)
      if (!brought.ok) return failedAt(brought, `counting ${item.name}`)

      db.transaction((tx) => linkItem(tx, item.id, thing.id, now))
      sent.set(item.id, {
        print: printOf(item),
        thing_id: thing.id,
        places: item.rooms.map(({ place_id }) => place_id),
      })
      step()
    }
  }

  return { ok: true }
}

const leftToSend = (db: Pick<Transaction, 'select'>, sent: ReadonlyMap<string, Sent>): Bringing[] =>
  itemsToBring(db, isNull(pantryItem.withdrawn_at)).filter(
    (item) => sent.get(item.id)?.print !== printOf(item),
  )

const listWhereItWas = (tx: Transaction, sent: ReadonlyMap<string, Sent>) => {
  const rooms = tx.select({ id: pantryPlace.id }).from(pantryPlace).all()

  for (const { thing_id, places } of sent.values()) {
    const item = tx
      .select({ id: pantryItem.id })
      .from(pantryItem)
      .where(eq(pantryItem.grotti_thing_id, thing_id))
      .get()
    if (item === undefined) continue

    for (const { id: place_id } of rooms.filter(({ id }) => places.includes(id))) {
      tx.insert(pantryItemPlace).values({ item_id: item.id, place_id }).onConflictDoNothing().run()
    }
  }
}

const finish = (
  { db, now, at }: Moving,
  pantry: GrottiPantry,
  sent: ReadonlyMap<string, Sent>,
): 'done' | 'more' | 'replaced' =>
  db.transaction((tx) => {
    if (highestSeenIn(tx, at) === undefined) return 'replaced'

    const newRoom = tx.select().from(pantryPlace).where(isNull(pantryPlace.grotti_place_id)).get()
    if (newRoom !== undefined || leftToSend(tx, sent).length > 0) return 'more'

    listWhereItWas(tx, sent)
    applyPantryIn(tx, pantry, now)
    const made = now().toISOString()
    saveSetting(tx, at, {
      seen: pantry.seen,
      highest_seen: pantry.seen,
      read_at: made,
      moved_at: made,
      move_problem: null,
    })

    return 'done'
  })

const MOST_ROUNDS = 10

export const movePantry = async (moving: Moving): Promise<Moved> => {
  const { db, at, report } = moving
  const sent = new Map<string, Sent>()
  let done = 0
  let total = 0
  const step = () => report((done += 1), total)

  db.update(pantryItem).set({ grotti_seq: 0 }).run()

  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    const rooms = db.select().from(pantryPlace).all().length
    total = done + rooms + leftToSend(db, sent).length
    report(done, total)

    const placed = await movePlaces(moving, step)
    if (!placed.ok) return placed

    const moved = await moveItems(moving, leftToSend(db, sent), sent, step)
    if (!moved.ok) return moved

    const pantry = await at.api.pantry(at.household_id)
    if (!pantry.ok) return failedAt(pantry, 'reading the pantry')

    const outcome = finish(moving, pantry.value, sent)
    if (outcome === 'done') return { ok: true }
    if (outcome === 'replaced') return failed('Grotti was connected again while the pantry was being moved.')
  }

  return failed('The pantry kept changing while it was being moved. Try again when nobody is counting.')
}
