import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Ask } from './api.ts'
import type { Kitchen } from './kitchen.testing.ts'

import { adoptCopy } from './adopting.ts'
import { createGrottiApi } from './api.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { NOW, now, openKitchen } from './kitchen.testing.ts'
import { movePantry } from './move.ts'

const ADDED = '2026-03-01T08:00:00.000Z'
const COUNTED = '2026-09-01T08:00:00.000Z'
const COPIED = '2026-09-10T07:50:00.000Z'
const SINCE = '2026-09-12T08:00:00.000Z'

let kitchen: Kitchen
let fake: ReturnType<typeof createFakeGrotti>

beforeEach(() => {
  kitchen = openKitchen()
  fake = createFakeGrotti()
  kitchen.connect()
})

afterEach(() => kitchen.handle.close())

const adopt = async () => {
  const pantry = await createGrottiApi(fake.ask).pantry('house')
  if (!pantry.ok) throw new Error('no pantry')

  return kitchen.db.transaction((tx) => adoptCopy(tx, pantry.value, now))
}

const move = (ask: Ask = fake.ask) =>
  movePantry({
    ...kitchen.work({ api: createGrottiApi(ask), household_id: 'house' }),
    report: () => undefined,
  })

const here = (name: string, cellar: string, spot: string, amount: number | null, counted_at = COUNTED) => {
  const item = kitchen.item(name, {
    created_at: ADDED,
    ...(amount === null ? {} : { stock_level: 'some', stock_amount: amount, counted_at }),
  })
  kitchen.put(item.id, cellar, spot)

  return item.id
}

const there = (name: string, place_id: string | null, spot: string, amount: number | null) => {
  const thing = fake.addThing(name)
  fake.count(thing, {
    place_id,
    spot,
    ...(amount === null ? { level: 'not_counted' } : { level: 'some', amount, unit: 'kg' }),
    change: { id: `copied ${name}`, made_at: COPIED, seen: 0 },
  })

  return thing
}

const stockOf = (name: string) =>
  fake.things
    .filter((thing) => thing.name === name)
    .flatMap(({ stock }) =>
      stock.map(({ place_id, spot, amounts }) => [
        fake.places.find(({ id }) => id === place_id)?.name ?? null,
        spot,
        amounts.map(({ amount }) => amount).join(),
      ]),
    )

const roomNames = () => kitchen.rooms().map(({ name }) => name)

describe('keeping what Grotti has when the pantry was copied there by hand', () => {
  it('takes the other room there for the one here, with its boxes, and doubles nothing', async () => {
    const cellar = kitchen.room('Cellar').id
    const boxes = fake.addPlace('Boxes', 'Cellar').id
    const [rice, beans] = [here('Rice', cellar, 'A', 5), here('Beans', cellar, 'B', null)]
    there('Rice', boxes, 'A', 5)
    there('beans', boxes, 'B', null)

    expect(await adopt()).toBe(2)
    expect(await move()).toEqual({ ok: true })

    expect(stockOf('Rice')).toEqual([['Boxes', 'A', '5']])
    expect(stockOf('beans')).toEqual([['Boxes', 'B', '']])
    expect(fake.places).toHaveLength(1)
    expect(roomNames()).toEqual(['Cellar, Boxes'])
    expect(kitchen.placesOf(rice)).toEqual([{ name: 'Cellar, Boxes', spot: 'A' }])
    expect(kitchen.placesOf(beans)).toEqual([{ name: 'Cellar, Boxes', spot: 'B' }])
    expect(kitchen.itemNow(rice).stock_amount).toBe(5)
  })

  it('ends the same when the move is cut off after any request', async () => {
    const seed = () => {
      const cellar = kitchen.room('Cellar').id
      const boxes = fake.addPlace('Boxes', 'Cellar').id
      const items = [here('Rice', cellar, 'A', 5), here('Oats', cellar, 'C', 2)]
      there('Rice', boxes, 'A', 4)

      return items
    }

    for (let allowed = 0; allowed < 7; allowed += 1) {
      kitchen.handle.close()
      kitchen = openKitchen()
      fake = createFakeGrotti()
      kitchen.connect()
      const [rice = '', oats = ''] = seed()
      await adopt()

      let left = allowed
      await move(async (asking) =>
        (left -= 1) < 0 ? { ok: false, why: 'unreachable' } : await fake.ask(asking),
      )
      expect(await move()).toEqual({ ok: true })

      expect(stockOf('Rice')).toEqual([['Boxes', 'A', '4']])
      expect(stockOf('Oats')).toEqual([['Cellar', 'C', '2']])
      expect([rice, oats].map((id) => kitchen.itemNow(id).stock_amount)).toEqual([4, 2])
    }
  })

  it('brings a count that Grotti lacks, or that is newer here, to the room there', async () => {
    const cellar = kitchen.room('Cellar').id
    const boxes = fake.addPlace('Boxes', 'Cellar').id
    here('Rice', cellar, 'A', 5)
    here('Oats', cellar, 'B', 3, SINCE)
    there('Rice', boxes, 'A', null)
    there('Oats', boxes, 'B', 2)

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([['Boxes', 'A', '5']])
    expect(stockOf('Oats')).toEqual([['Boxes', 'B', '3']])
  })

  it('keeps the counts there when they are in several rooms, whichever is newer', async () => {
    const cellar = kitchen.room('Cellar').id
    here('Rice', cellar, 'A', 5, SINCE)
    const rice = there('Rice', fake.addPlace('Boxes').id, '', 4)
    fake.count(rice, {
      place_id: fake.addPlace('Shelf').id,
      level: 'some',
      amount: 1,
      unit: 'kg',
      change: { id: 'second', made_at: COPIED, seen: 0 },
    })

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([
      ['Boxes', '', '4'],
      ['Shelf', '', '1'],
    ])
  })

  it('keeps where a thing is here when it has no room there', async () => {
    const cellar = kitchen.room('Cellar').id
    const rice = here('Rice', cellar, 'A', 5)
    there('Rice', null, '', 5)

    await adopt()
    await move()

    expect(kitchen.itemNow(rice).stock_amount).toBe(5)
    expect(kitchen.placesOf(rice)).toEqual([{ name: 'Cellar', spot: 'A' }])
  })

  it('keeps a note that only stands here, and what points at the thing', async () => {
    const rice = here('Rice', kitchen.room('Cellar').id, 'A', 5)
    kitchen.db.$client.prepare('update pantry_item set note = ? where id = ?').run('Dry weight', rice)
    kitchen.tag(rice, 'Nuts')
    const line = kitchen.ingredient(rice, 2)
    there('Rice', fake.addPlace('Boxes').id, 'A', 5)

    await adopt()
    await move()

    expect(kitchen.itemNow(rice)).toMatchObject({ note: 'Dry weight', unchecked: false, withdrawn_at: null })
    expect(kitchen.tags(rice)).toEqual(['Nuts'])
    expect(line()).toMatchObject({ item_id: rice, amount: 2 })
  })

  it('adds a room that something here still needs, and one that was empty', async () => {
    const cellar = kitchen.room('Cellar').id
    kitchen.room('Attic')
    here('Rice', cellar, 'A', 5)
    const oats = here('Oats', cellar, 'C', 2)
    there('Rice', fake.addPlace('Boxes').id, 'A', 5)

    await adopt()
    await move()

    expect(fake.places.map(({ name }) => name).toSorted()).toEqual(['Attic', 'Boxes', 'Cellar'])
    expect(kitchen.placesOf(oats)).toEqual([{ name: 'Cellar', spot: 'C' }])
  })

  it('leaves a thing alone that Grotti only has the name of, and one that is withdrawn here', async () => {
    const cellar = kitchen.room('Cellar').id
    const rice = here('Rice', cellar, 'A', 5)
    kitchen.item('Beans', { withdrawn_at: NOW })
    fake.addThing('Rice')
    there('Beans', fake.addPlace('Boxes').id, 'A', 5)

    expect(await adopt()).toBe(0)
    await move()

    expect(stockOf('Rice')).toEqual([['Cellar', 'A', '5']])
    expect(kitchen.itemNow(rice).stock_amount).toBe(5)
  })
})
