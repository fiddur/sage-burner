import type { SQL } from 'drizzle-orm'

import { MOST_IN_GROTTI, summedIn } from '@sage-burner/shared'
import { asc, eq } from 'drizzle-orm'
import { createHash } from 'node:crypto'

import type { Database } from '../db/index.ts'
import type { HeldCount } from '../db/schema.ts'
import type { GrottiStock, GrottiThing, GrottiWritten } from './answers.ts'
import type { ActingFor, Counting, Refusal } from './api.ts'
import type { GrottiAtWork } from './setting.ts'

import { account, pantryItem, pantryItemPlace, pantryPlace } from '../db/schema.ts'
import { isCalled } from './copy.ts'
import { lastDone } from './counts.ts'

export const thingsIn = ({ changes }: GrottiWritten): GrottiThing[] =>
  changes.flatMap(({ thing }) => (thing === null ? [] : [thing]))

export const itemsToBring = (db: Pick<Database, 'select'>, where: SQL | undefined) => {
  const items = db
    .select({
      id: pantryItem.id,
      name: pantryItem.name,
      note: pantryItem.note,
      unit: pantryItem.unit,
      grotti_thing_id: pantryItem.grotti_thing_id,
      stock_level: pantryItem.stock_level,
      stock_amount: pantryItem.stock_amount,
      counted_by: pantryItem.counted_by,
      counted_by_name: account.name,
      counted_by_said: pantryItem.counted_by_said,
      counted_at: pantryItem.counted_at,
      counts: pantryItem.counts,
      created_at: pantryItem.created_at,
    })
    .from(pantryItem)
    .leftJoin(account, eq(account.id, pantryItem.counted_by))
    .where(where)
    .orderBy(asc(pantryItem.created_at), asc(pantryItem.id))
    .all()
  const placings = db
    .select({
      item_id: pantryItemPlace.item_id,
      place_id: pantryPlace.id,
      grotti_place_id: pantryPlace.grotti_place_id,
      spot: pantryItemPlace.spot,
    })
    .from(pantryItemPlace)
    .innerJoin(pantryPlace, eq(pantryPlace.id, pantryItemPlace.place_id))
    .orderBy(asc(pantryPlace.order), asc(pantryPlace.id))
    .all()

  return items.map((item) => ({ ...item, rooms: placings.filter(({ item_id }) => item_id === item.id) }))
}
export type Bringing = ReturnType<typeof itemsToBring>[number]

export const printOf = ({ grotti_thing_id: _, ...item }: Bringing): string => JSON.stringify(item)

const hashed = (...parts: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 60)

const LEFT: ActingFor = { id: 'left', name: 'Somebody who has left' }

const MOST_ID = 200

const saidBy = (name: string | null): ActingFor =>
  name === null ? LEFT : { id: `said:${name}`.slice(0, MOST_ID).toWellFormed(), name }

const whoCounted = ({ counted_by, counted_by_name, counted_by_said }: Bringing): ActingFor =>
  counted_by === null ? saidBy(counted_by_said) : { id: counted_by, name: counted_by_name ?? 'Somebody' }

interface Counted {
  counting: Counting
  loses_amounts: boolean
  by: ActingFor
  made_at: string
}

type Room = Bringing['rooms'][number]

const whereIn = (room: Room | undefined): Pick<Counting, 'place_id' | 'spot'> =>
  room === undefined ? { place_id: null } : { place_id: room.grotti_place_id, spot: room.spot }

const amountOf = (
  amounts: HeldCount['amounts'],
  unit: string,
): Pick<Counting, 'amount' | 'unit'> | undefined => {
  const [first] = amounts
  if (first === undefined) return {}

  const inOne = [unit, first.unit].flatMap((wanted) => {
    const amount = summedIn(amounts, wanted)

    return amount === undefined ? [] : [{ amount, unit: wanted }]
  })

  return inOne.at(0)
}

const countedEach = (item: Bringing): Counted[] =>
  item.counts.flatMap(({ place_id, level, amounts, by_name, at }) => {
    if (level === null) return []

    const room = item.rooms.find((one) => one.place_id === place_id)
    const amount = amountOf(amounts, item.unit)

    return [
      {
        counting: { ...whereIn(room), level, ...amount },
        loses_amounts: amount === undefined,
        by:
          at !== null && at === item.counted_at && item.counted_by !== null
            ? whoCounted(item)
            : saidBy(by_name),
        made_at: at ?? item.created_at,
      },
    ]
  })

const countedOnce = (item: Bringing): Counted[] => {
  const { stock_level: level, stock_amount, counted_at, created_at, unit, rooms } = item
  if (level === null) return []

  const [first] = rooms
  const amount = stock_amount === null ? {} : { amount: stock_amount, unit }
  const places = level === 'out' && rooms.length > 0 ? rooms : [first]

  return places.map((room) => ({
    counting: { ...whereIn(room), level, ...amount },
    loses_amounts: false,
    by: whoCounted(item),
    made_at: counted_at ?? created_at,
  }))
}

const countedIn = (item: Bringing): Counted[] =>
  item.counts.length > 0 ? countedEach(item) : countedOnce(item)

type Brought = Refusal | { ok: true; thing: GrottiThing }

const BEFORE_EVERYTHING = '1970-01-01T00:00:00.000Z'

const rowIn = ({ stock }: GrottiThing, place_id: string | null): GrottiStock | undefined =>
  stock.find((row) => row.place_id === place_id)

const isNewsTo = (row: GrottiStock | undefined, { loses_amounts, made_at }: Counted): boolean => {
  const last = row === undefined ? undefined : lastDone(row)
  if (last === undefined) return true

  return !loses_amounts && Date.parse(made_at) > Date.parse(last.at)
}

const afterNotCounted = (row: GrottiStock | undefined, counted: Counted): Counted => {
  const last = row?.level === 'not_counted' ? lastDone(row) : undefined
  if (last === undefined || Date.parse(counted.made_at) > Date.parse(last.at)) return counted

  return { ...counted, made_at: new Date(Date.parse(last.at) + 1).toISOString() }
}

const isCountedElsewhere = (
  { grotti_thing_id }: Bringing,
  thing: GrottiThing,
  { counting: { level, place_id }, made_at }: Counted,
): boolean => {
  if (level === 'out' || grotti_thing_id === null || !isCalled(thing, grotti_thing_id)) return false

  const counted = Date.parse(made_at)

  return thing.stock
    .filter((row) => row.place_id !== place_id)
    .some((row) => {
      const last = Date.parse(lastDone(row)?.at ?? '')

      return last === counted || (row.place_id === null && last > counted)
    })
}

const saysNothingNew = ({ stock }: GrottiThing, { level, place_id }: Counting): boolean =>
  level === 'out' && place_id === null && stock.length > 0

const isMissingSpot = (row: GrottiStock | undefined, spot: string): boolean =>
  row === undefined || (spot !== '' && row.spot === '' && row.used_up === null)

export const bringStock = async (
  { api, household_id }: GrottiAtWork,
  item: Bringing,
  thing: GrottiThing,
): Promise<Brought> => {
  let latest = thing

  const send = async (
    counting: Counting,
    by: ActingFor | undefined,
    made_at: string,
  ): Promise<Refusal | undefined> => {
    const { place_id, level, spot, amount } = counting
    const id = hashed(household_id, item.id, place_id ?? '', made_at, level, spot ?? '')
    const most = amount === undefined ? {} : { amount: Math.min(amount, MOST_IN_GROTTI) }
    const answer = await api.setStock(thing.id, { ...counting, ...most }, by, { id, made_at, seen: 0 })
    if (!answer.ok) return answer
    latest = thingsIn(answer.value).at(0) ?? latest

    return undefined
  }

  for (const said of countedIn(item)) {
    const { spot = '', ...counting } = said.counting
    const row = rowIn(latest, counting.place_id)
    const counted = item.counts.length === 0 ? afterNotCounted(row, said) : said
    if (!isNewsTo(row, counted)) continue
    if (row === undefined && saysNothingNew(latest, counting)) continue
    if (row === undefined && isCountedElsewhere(item, thing, counted)) continue

    const isOurs = isMissingSpot(row, spot)
    const refused = await send({ ...counting, ...(isOurs ? { spot } : {}) }, counted.by, counted.made_at)
    if (refused !== undefined) return refused
  }

  for (const { grotti_place_id, spot } of item.rooms) {
    const row = rowIn(latest, grotti_place_id)
    if (!isMissingSpot(row, spot)) continue

    const refused = await send(
      { place_id: grotti_place_id, level: 'not_counted', spot },
      undefined,
      row === undefined ? item.created_at : BEFORE_EVERYTHING,
    )
    if (refused !== undefined) return refused
  }

  return { ok: true, thing: latest }
}

type Added = Refusal | { ok: true; added: { item: Bringing; thing: GrottiThing | undefined }[] }

const addAs = async (
  { api, household_id }: GrottiAtWork,
  items: readonly Bringing[],
  idOf: (item: Bringing) => string,
  by: ActingFor | undefined,
): Promise<Added> => {
  const answer = await api.addThings(
    household_id,
    items.map((item) => ({ id: idOf(item), name: item.name, note: item.note })),
    by,
  )
  if (!answer.ok) return answer
  const things = thingsIn(answer.value)

  return {
    ok: true,
    added: items.map((item) => ({ item, thing: things.find((thing) => isCalled(thing, idOf(item))) })),
  }
}

const isTaken = (answer: Added): boolean => !answer.ok && answer.why === 'refused' && answer.status === 400

export const bringThings = async (
  at: GrottiAtWork,
  items: readonly Bringing[],
  by?: ActingFor,
): Promise<Added> => {
  const answer = await addAs(at, items, ({ id, grotti_thing_id }) => grotti_thing_id ?? id, by)
  const [item] = items
  if (!isTaken(answer) || item === undefined) return answer
  if (items.length === 1) return await addAs(at, items, ({ id }) => hashed(at.household_id, id), by)

  const added = []
  for (const one of items) {
    const alone = await bringThings(at, [one], by)
    if (!alone.ok) return alone
    added.push(...alone.added)
  }

  return { ok: true, added }
}
