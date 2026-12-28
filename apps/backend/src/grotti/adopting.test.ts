import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Ask } from './api.ts'
import type { Kitchen } from './kitchen.testing.ts'

import { pantryItem } from '../db/schema.ts'
import { adoptCopy } from './adopting.ts'
import { createGrottiApi } from './api.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { NOW, now, openKitchen, pantryOf, thingOf } from './kitchen.testing.ts'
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
    ...(spot === '' ? {} : { spot }),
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

  it('adds a room that something here still needs, and no empty one', async () => {
    const cellar = kitchen.room('Cellar').id
    kitchen.room('Attic')
    here('Rice', cellar, 'A', 5)
    const oats = here('Oats', cellar, 'C', 2)
    there('Rice', fake.addPlace('Boxes').id, 'A', 5)

    await adopt()
    await move()

    expect(fake.places.map(({ name }) => name).toSorted()).toEqual(['Boxes', 'Cellar'])
    expect(kitchen.placesOf(oats)).toEqual([{ name: 'Cellar', spot: 'C' }])
  })

  it('takes a pantry that was moved to another household before for the one that was copied here', async () => {
    const cellar = kitchen.room('Cellar').id
    const rice = here('Rice', cellar, 'A', 5)
    fake.addThing('Rice')
    await move()
    fake = createFakeGrotti()
    fake.addPlace('Hall')
    there('Rice', fake.addPlace('Boxes', 'Cellar').id, 'A', 5)

    expect(await adopt()).toBe(1)
    expect(await move()).toEqual({ ok: true })

    expect(stockOf('Rice')).toEqual([['Boxes', 'A', '5']])
    expect(roomNames()).toEqual(['Hall', 'Cellar, Boxes'])
    expect(kitchen.itemNow(rice)).toMatchObject({ stock_amount: 5, withdrawn_at: null })
  })

  it('does not put back what was removed or cleared in Grotti while it was disconnected', async () => {
    const rice = here('Rice', kitchen.room('Cellar').id, 'A', 5)
    kitchen.db.$client.prepare('update pantry_item set note = ? where id = ?').run('Dry weight', rice)
    await move()
    const [thing] = fake.things
    if (thing === undefined) throw new Error('Rice was not moved')
    fake.places.length = 0
    thing.stock = []
    thing.note = ''
    fake.count(thing, {
      place_id: fake.addPlace('Boxes').id,
      level: 'not_counted',
      change: { id: 'unsaid', made_at: '2026-09-18T11:00:00.000Z', seen: 0 },
    })

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([['Boxes', '', '']])
    expect(thing.note).toBe('')
    expect(fake.places.map(({ name }) => name)).toEqual(['Boxes'])
    expect(kitchen.itemNow(rice)).toMatchObject({ note: '', stock_level: null })
  })

  it('does not write the sum of two rooms in the one that is left after a wrong answer', async () => {
    const rice = here('Rice', kitchen.room('Cellar').id, 'A', 5, SINCE)
    const thing = there('Rice', fake.addPlace('Boxes').id, 'A', 5)
    await move()
    expect(kitchen.itemNow(rice).stock_amount).toBe(10)
    fake.places.splice(1)
    thing.stock.splice(1)

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([['Boxes', 'A', '5']])
    expect(kitchen.itemNow(rice).stock_amount).toBe(5)
  })

  it('brings everything about a thing that Grotti has forgotten all but the name of', async () => {
    const rice = here('Rice', kitchen.room('Cellar').id, 'A', 5)
    await move()
    fake = createFakeGrotti()
    fake.addThing('Rice').id = kitchen.itemNow(rice).grotti_thing_id ?? ''

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([['Cellar', 'A', '5']])
    expect(kitchen.itemNow(rice).stock_amount).toBe(5)
  })

  it('brings a newer count to the room where Grotti says that it is out', async () => {
    const oats = here('Oats', kitchen.room('Cellar').id, 'C', 6, SINCE)
    const thing = fake.addThing('Oats')
    fake.count(thing, {
      place_id: fake.addPlace('Boxes').id,
      level: 'out',
      change: { id: 'out', made_at: COPIED, seen: 0 },
    })

    await adopt()
    await move()

    expect(stockOf('Oats')).toEqual([['Boxes', '', '6']])
    expect(kitchen.placesOf(oats).map(({ name }) => name)).toEqual(['Boxes'])
  })

  it('adds no row without a room for a thing that is out in every room there', async () => {
    here('Bread', kitchen.room('Cellar').id, '', null)
    const bread = fake.addThing('Bread')
    for (const name of ['Freezer', 'Shelf']) {
      const change = { id: `out ${name}`, made_at: COPIED, seen: 0 }
      fake.count(bread, { place_id: fake.addPlace(name).id, level: 'out', change })
    }

    await adopt()
    for (const _time of ['once', 'again']) expect(await move()).toEqual({ ok: true })

    expect(stockOf('Bread').map(([room]) => room)).toEqual(['Freezer', 'Shelf'])
    expect(kitchen.itemNamed('Bread')).toMatchObject([{ stock_level: 'out' }])
  })

  it('keeps the amount of a newer count in another unit', async () => {
    const cellar = kitchen.room('Cellar').id
    const rice = here('Rice', cellar, 'A', null)
    kitchen.db
      .update(pantryItem)
      .set({
        grotti_thing_id: 'elsewhere',
        stock_level: 'some',
        counted_at: SINCE,
        counts: [
          {
            place_id: cellar,
            level: 'some',
            amounts: [{ amount: 2, unit: 'packets' }],
            by_name: 'Kim',
            at: SINCE,
          },
        ],
      })
      .where(eq(pantryItem.id, rice))
      .run()
    const thing = there('Rice', fake.addPlace('Boxes').id, 'A', 1)

    await adopt()
    await move()

    expect(thing.stock.map(({ amounts }) => amounts)).toEqual([[{ amount: 2, unit: 'packets' }]])
  })

  it('knows a thing by its id when a move was cut off before it was linked', async () => {
    const oats = here('Oats', kitchen.room('Cellar').id, 'A', 5)
    const thing = there('Rolled oats', fake.addPlace('Boxes').id, 'B', 4)
    thing.id = oats

    expect(await adopt()).toBe(1)
    await move()

    expect(stockOf('Rolled oats')).toEqual([['Boxes', 'B', '4']])
  })

  it('keeps the latest count and the note when two things here are one there', async () => {
    const cellar = kitchen.room('Cellar').id
    here('Rice', cellar, 'A', null)
    const basmati = here('Basmati', cellar, 'B', 5)
    kitchen.db.$client.prepare('update pantry_item set note = ? where id = ?').run('Long grain', basmati)
    const thing = there('Rice', fake.addPlace('Boxes').id, 'A', null)
    thing.other_names.push('Basmati')

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([['Boxes', 'A', '5']])
    expect(thing.note).toBe('Long grain')
    expect(kitchen.items().filter(({ withdrawn_at }) => withdrawn_at === null)).toHaveLength(1)
  })

  it('keeps a spot that only stands here when the room is the same', async () => {
    const rice = here('Rice', kitchen.room('Cellar').id, 'R2', 5)
    there('Rice', fake.addPlace('Cellar').id, '', 5)

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([['Cellar', 'R2', '5']])
    expect(kitchen.placesOf(rice)).toEqual([{ name: 'Cellar', spot: 'R2' }])
  })

  it('brings a newer count to the only amount there, in a room or in none', async () => {
    const cellar = kitchen.room('Cellar').id
    const kim = kitchen.person('Kim')
    const rice = here('Rice', cellar, 'A', 6, SINCE)
    kitchen.db.$client.prepare('update pantry_item set counted_by = ? where id = ?').run(kim, rice)
    here('Oats', cellar, 'C', 7, SINCE)
    const thing = there('Rice', fake.addPlace('Boxes').id, '', 4)
    fake.count(thing, {
      place_id: fake.addPlace('Shelf').id,
      level: 'not_counted',
      change: { id: 'second', made_at: COPIED, seen: 0 },
    })
    there('Oats', null, '', 4)

    await adopt()
    await move()

    expect(stockOf('Rice')).toEqual([
      ['Boxes', '', '6'],
      ['Shelf', '', ''],
    ])
    expect(thing.stock[0]?.counted_by).toMatchObject({ name: 'Kim' })
    expect(stockOf('Oats')).toEqual([
      [null, '', '7'],
      ['Cellar', 'C', ''],
    ])
  })

  it('goes by what a thing is called before what else it is called', async () => {
    const rice = here('Rice', kitchen.room('Cellar').id, 'A', 5)
    const boxes = fake.addPlace('Boxes').id
    const real = there('Rice', boxes, 'A', 4)
    there('Wild rice', boxes, 'B', 1).other_names.push('Rice')

    await adopt()

    expect(kitchen.itemNow(rice).grotti_thing_id).toBe(real.id)
  })

  describe('when a name here has another name in parentheses', () => {
    const alsoCalled = (name: string, ...others: string[]) => {
      const thing = there(name, fake.addPlace('Spice rack', 'Kitchen').id, '', 2)
      thing.other_names.push(...others)

      return thing
    }

    const spice = (name: string) => here(name, kitchen.room('Kitchen').id, 'Rack', 2)

    it.each([
      ['Cumin (spiskummin)', 'Cumin', 'Spiskummin'],
      ['Seville orange (pomerans) peel, pieces', 'Seville orange peel, pieces', 'Pomerans'],
    ])('takes %s for the thing that has both names', async (name, called, other) => {
      const thing = alsoCalled(called, other)
      const id = spice(name)

      expect(await adopt()).toBe(1)
      await move()

      expect(fake.things).toHaveLength(1)
      expect(thing.other_names).toEqual([other])
      expect(stockOf(called)).toEqual([['Spice rack', '', '2']])
      expect(kitchen.itemNow(id)).toMatchObject({ name: called, grotti_thing_id: thing.id })
    })

    it('brings what is here to a thing that Grotti only has the names of', async () => {
      fake.addThing('Cumin').other_names.push('Spiskummin')
      const id = spice('Cumin (spiskummin)')

      await adopt()
      await move()

      expect(fake.things).toHaveLength(1)
      expect(stockOf('Cumin')).toEqual([['Kitchen', 'Rack', '2']])
      expect(kitchen.itemNow(id).stock_amount).toBe(2)
    })

    it('makes one of it and of what has the name without them here', async () => {
      alsoCalled('Cumin', 'Spiskummin')
      const line = kitchen.ingredient(spice('Cumin (spiskummin)'), 1)
      const plain = kitchen.item('Cumin', { created_at: '2026-01-01T00:00:00.000Z' })

      await adopt()
      await move()

      expect(fake.things).toHaveLength(1)
      expect(line().item_id).toBe(plain.id)
    })

    it.each([
      ['Grotti does not know what is in them', 'Milk (oat)', ['Milk'], []],
      ['it knows only one of them', 'Cumin (spiskummin) (ground)', ['Cumin'], ['Spiskummin']],
      ['only what is in them is known', 'Roman spice (cumin)', ['Cumin'], ['Spiskummin']],
      ['nothing is in them', 'Milk ()', ['Milk'], []],
      ['two things have both names', 'Cumin (spiskummin)', ['Cumin', 'Cumin seeds'], ['Spiskummin', 'Cumin']],
    ])('adds it as a thing of its own when %s', async (_why, name, called, others) => {
      for (const one of called) alsoCalled(one, ...others)
      const id = spice(name)

      expect(await adopt()).toBe(0)
      await move()

      expect(fake.things.map((thing) => thing.name)).toEqual([...called, name])
      expect(kitchen.itemNow(id).name).toBe(name)
    })

    it('leaves one that is withdrawn here, and one that is removed there, as they are', async () => {
      const id = kitchen.item('Cumin (spiskummin)', { withdrawn_at: NOW }).id
      alsoCalled('Cumin', 'Spiskummin')
      await adopt()
      expect(kitchen.itemNow(id).name).toBe('Cumin (spiskummin)')

      const rice = spice('Rice (ris)')
      const removed = thingOf({ name: 'Rice', other_names: ['Ris'], removed: true })
      kitchen.db.transaction((tx) => adoptCopy(tx, pantryOf({ things: [removed] }), now))
      expect(kitchen.itemNow(rice).name).toBe('Rice (ris)')
    })

    it('takes the thing that has the whole name first', async () => {
      alsoCalled('Cumin', 'Spiskummin')
      const whole = alsoCalled('Cumin (spiskummin)')
      const id = spice('Cumin (spiskummin)')

      await adopt()

      expect(kitchen.itemNow(id).grotti_thing_id).toBe(whole.id)
    })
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
