import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { GrottiPantry, GrottiThing } from './answers.ts'
import type { Kitchen } from './kitchen.testing.ts'

import { applyPantry, applyThings } from './copy.ts'
import { NOW, now, openKitchen, pantryOf, stockOf, thingOf } from './kitchen.testing.ts'

let kitchen: Kitchen

beforeEach(() => {
  kitchen = openKitchen()
})

afterEach(() => kitchen.handle.close())

const apply = (...things: GrottiThing[]) => applyThings(kitchen.db, things, now)
const applyAll = (over: Partial<GrottiPantry>) => applyPantry(kitchen.db, pantryOf(over), now)

const KITCHEN = { id: 'place-kitchen', name: 'Kitchen', room: '' }
const CELLAR = { id: 'place-cellar', name: 'Cellar', room: '' }

describe('finding which item a thing is', () => {
  it('knows it by its link, and takes its new name and note', () => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-1' })

    apply(thingOf({ name: 'Brown rice', note: 'In the tin', seq: 7 }))

    expect(kitchen.items()).toHaveLength(1)
    expect(kitchen.itemNow(rice.id)).toMatchObject({
      name: 'Brown rice',
      note: 'In the tin',
      grotti_seq: 7,
    })
  })

  it('knows it by a link to another of its ids, and links to the one it has now', () => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'old' })

    apply(thingOf({ also_ids: ['old'] }))

    expect(kitchen.itemNow(rice.id).grotti_thing_id).toBe('thing-1')
  })

  it('knows it by the id that an item was sent with', () => {
    const rice = kitchen.item('Rice')

    apply(thingOf({ name: 'Ris', also_ids: [rice.id] }))

    expect(kitchen.items()).toHaveLength(1)
    expect(kitchen.itemNow(rice.id)).toMatchObject({ name: 'Ris', grotti_thing_id: 'thing-1' })
  })

  it('knows an unlinked item by its name or another name, whatever the capitals', () => {
    const rice = kitchen.item(' RICE')
    const oats = kitchen.item('Oats')

    apply(thingOf(), thingOf({ id: 'thing-2', name: 'Havre', other_names: ['oats'] }))

    expect(kitchen.items()).toHaveLength(2)
    expect(kitchen.itemNow(rice.id).grotti_thing_id).toBe('thing-1')
    expect(kitchen.itemNow(oats.id)).toMatchObject({ grotti_thing_id: 'thing-2', name: 'Havre' })
  })

  it('brings back a withdrawn item of the same name rather than making a second', () => {
    const rice = kitchen.item('Rice', { withdrawn_at: NOW })

    apply(thingOf())

    expect(kitchen.items()).toHaveLength(1)
    expect(kitchen.itemNow(rice.id).withdrawn_at).toBeNull()
  })

  it('leaves an item alone that is linked to another thing of the same name', () => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'other' })

    apply(thingOf())

    expect(kitchen.items()).toHaveLength(2)
    expect(kitchen.itemNow(rice.id).grotti_thing_id).toBe('other')
  })
})

describe('a thing that nobody here knows', () => {
  it('becomes an item to look through, in the unit it was counted in', () => {
    apply(thingOf({ stock: [stockOf({ amounts: [{ amount: 2, unit: 'l' }] })] }))

    expect(kitchen.items()).toMatchObject([
      { name: 'Rice', kind: 'staple', unit: 'l', unchecked: true, stock_level: 'some', stock_amount: 2 },
    ])
  })

  it('is counted in pieces when it has no amount, or a unit too long for here', () => {
    apply(
      thingOf(),
      thingOf({
        id: 'thing-2',
        name: 'Tea',
        stock: [stockOf({ amounts: [{ amount: 2, unit: 'x'.repeat(21) }] })],
      }),
    )

    expect(kitchen.items().map(({ unit }) => unit)).toEqual(['pcs', 'pcs'])
  })

  it('is left out when it has been removed', () => {
    apply(thingOf({ removed: true }))

    expect(kitchen.items()).toHaveLength(0)
  })
})

describe('what is written on an item that was here', () => {
  it('keeps its kind, unit and allergies, and is not marked to look through', () => {
    const rice = kitchen.item('Rice', { kind: 'breakfast', unit: 'g' })
    kitchen.tag(rice.id, 'Test gluten')

    apply(thingOf({ stock: [stockOf({ amounts: [{ amount: 2, unit: 'kg' }] })] }))

    expect(kitchen.itemNow(rice.id)).toMatchObject({
      kind: 'breakfast',
      unit: 'g',
      stock_amount: 2000,
      unchecked: false,
    })
    expect(kitchen.tags(rice.id)).toEqual(['Test gluten'])
  })

  it('is withdrawn with the thing and comes back with it', () => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-1' })

    apply(thingOf({ removed: true, seq: 2 }))
    expect(kitchen.itemNow(rice.id).withdrawn_at).toBe(NOW)

    apply(thingOf({ seq: 3 }))
    expect(kitchen.itemNow(rice.id).withdrawn_at).toBeNull()
  })

  it('skips a thing older than what is here, and takes one as new', () => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-1', grotti_seq: 5 })

    apply(thingOf({ name: 'Old', seq: 4 }))
    expect(kitchen.itemNow(rice.id).name).toBe('Rice')

    apply(thingOf({ name: 'Same', seq: 5 }))
    expect(kitchen.itemNow(rice.id).name).toBe('Same')
  })

  it('lets two linked things swap names', () => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-1' })
    const oats = kitchen.item('Oats', { grotti_thing_id: 'thing-2' })

    apply(thingOf({ name: 'Oats' }), thingOf({ id: 'thing-2', name: 'Rice' }))

    expect(kitchen.itemNow(rice.id).name).toBe('Oats')
    expect(kitchen.itemNow(oats.id).name).toBe('Rice')
  })
})

describe('where a thing is and how much', () => {
  const counted = (...stock: Parameters<typeof stockOf>[0][]) => {
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-1' })
    apply(thingOf({ stock: stock.map((one) => stockOf(one)) }))

    return kitchen.itemNow(rice.id)
  }

  beforeEach(() => {
    kitchen.room('Kitchen', { grotti_place_id: 'place-kitchen' })
    kitchen.room('Cellar', { grotti_place_id: 'place-cellar' })
  })

  it('has a placement and a count for each room, and only a count without a room', () => {
    const [kitchens] = kitchen.rooms()
    const { id, counts } = counted(
      { place_id: 'place-kitchen', spot: 'R2', amounts: [{ amount: 1, unit: 'kg' }] },
      { place_id: null, level: 'plenty' },
    )

    expect(kitchen.placesOf(id)).toEqual([{ name: 'Kitchen', spot: 'R2' }])
    expect(counts).toEqual([
      {
        place_id: kitchens?.id,
        level: 'some',
        amounts: [{ amount: 1, unit: 'kg' }],
        by_name: 'Kim',
        at: '2026-09-10T10:00:00.000Z',
      },
      { place_id: null, level: 'plenty', amounts: [], by_name: 'Kim', at: '2026-09-10T10:00:00.000Z' },
    ])
  })

  it('says nobody counted where nobody has, but keeps the room', () => {
    const { id, counts, stock_level } = counted({ place_id: 'place-cellar', level: 'not_counted' })

    expect(counts).toMatchObject([{ level: null, amounts: [], by_name: null, at: null }])
    expect(stock_level).toBeNull()
    expect(kitchen.placesOf(id)).toEqual([{ name: 'Cellar', spot: '' }])
  })

  it('counts a room it does not know as no room', () => {
    const { id, counts } = counted({ place_id: 'place-new', level: 'plenty' })

    expect(counts).toMatchObject([{ place_id: null, level: 'plenty' }])
    expect(kitchen.placesOf(id)).toEqual([])
  })

  it('does not list a room for “out” without a spot, unless it was there before', () => {
    const { id, counts, stock_level } = counted(
      { place_id: 'place-cellar', level: 'out' },
      { place_id: 'place-kitchen', level: 'plenty' },
    )

    expect(counts).toMatchObject([{ level: 'plenty' }])
    expect(stock_level).toBe('plenty')
    expect(kitchen.placesOf(id).map(({ name }) => name)).toEqual(['Kitchen'])
  })

  it('is out when that is all there is to say, without a room', () => {
    const { id, counts, stock_level } = counted({ place_id: 'place-cellar', level: 'out' })

    expect(counts).toMatchObject([{ place_id: null, level: 'out' }])
    expect(stock_level).toBe('out')
    expect(kitchen.placesOf(id)).toEqual([])
  })

  it('says who did something last, and when, also when it was put in or used up', () => {
    const put = { by: { name: 'Robin' }, at: '2026-09-12T10:00:00.000Z' }
    const { counts, counted_by_said, counted_at } = counted(
      { place_id: 'place-cellar', amounts: [{ amount: 3, unit: 'kg' }], added: [put] },
      { place_id: 'place-kitchen', level: 'out', spot: 'R2', used_up: { ...put, by: { name: 'Elin' } } },
    )

    expect(counts).toMatchObject([
      { by_name: 'Robin', at: put.at },
      { by_name: 'Elin', at: put.at },
    ])
    expect([counted_by_said, counted_at]).toEqual(['Elin', put.at])
  })

  it('keeps “out” with a spot, and in a room it is listed in', () => {
    const { id, stock_level } = counted({ place_id: 'place-cellar', level: 'out', spot: 'R2' })
    expect(kitchen.placesOf(id)).toEqual([{ name: 'Cellar', spot: 'R2' }])
    expect(stock_level).toBe('out')

    apply(thingOf({ stock: [stockOf({ place_id: 'place-cellar', level: 'out' })] }))
    expect(kitchen.placesOf(id)).toEqual([{ name: 'Cellar', spot: '' }])
  })

  it('has plenty in all when there is plenty anywhere', () => {
    expect(
      counted(
        { place_id: 'place-kitchen', level: 'plenty' },
        { place_id: 'place-cellar', amounts: [{ amount: 1, unit: 'kg' }] },
      ),
    ).toMatchObject({ stock_level: 'plenty', stock_amount: null })
  })

  it('adds up what there is in the unit of the item', () => {
    expect(
      counted(
        { place_id: 'place-kitchen', amounts: [{ amount: 500, unit: 'g' }] },
        { place_id: 'place-cellar', amounts: [{ amount: 2, unit: 'kg' }] },
      ),
    ).toMatchObject({ stock_level: 'some', stock_amount: 2.5 })
  })

  it('has no amount in all when units do not add up, or one room has no amount', () => {
    expect(
      counted({
        place_id: 'place-kitchen',
        amounts: [
          { amount: 1, unit: 'kg' },
          { amount: 2, unit: 'pkt' },
        ],
      }),
    ).toMatchObject({ stock_level: 'some', stock_amount: null })

    apply(
      thingOf({
        stock: [
          stockOf({ place_id: 'place-kitchen', amounts: [{ amount: 1, unit: 'kg' }] }),
          stockOf({ place_id: 'place-cellar' }),
        ],
      }),
    )
    expect(kitchen.items()).toMatchObject([{ stock_level: 'some', stock_amount: null }])
  })

  it('is out only when it is out everywhere it is', () => {
    expect(
      counted(
        { place_id: 'place-kitchen', level: 'out', spot: 'A' },
        { place_id: 'place-cellar', level: 'out', spot: 'B' },
      ).stock_level,
    ).toBe('out')

    apply(
      thingOf({
        stock: [
          stockOf({ place_id: 'place-kitchen', level: 'out', spot: 'A' }),
          stockOf({ place_id: 'place-cellar', level: 'not_counted' }),
        ],
      }),
    )
    expect(kitchen.items()).toMatchObject([{ stock_level: null, counted_at: null, counted_by_said: null }])
  })

  it('was counted by whoever counted last', () => {
    const bo = kitchen.person('Bo')
    const rice = kitchen.item('Rice', {
      grotti_thing_id: 'thing-1',
      counted_by: bo,
      stock_level: 'out',
      counted_at: NOW,
    })
    apply(
      thingOf({
        stock: [
          stockOf({ level: 'plenty', counted_by: { name: 'Last' }, counted_at: '2026-09-12T10:00:00.000Z' }),
          stockOf({ place_id: 'place-cellar', level: 'plenty', counted_by: { name: 'First' } }),
        ],
      }),
    )

    expect(kitchen.itemNow(rice.id)).toMatchObject({
      counted_by: null,
      counted_by_said: 'Last',
      counted_at: '2026-09-12T10:00:00.000Z',
    })
  })
})

describe('two items that are one thing', () => {
  const merged = (from_unit: string, into_unit: string, amount: number | null = 500) => {
    const into = kitchen.item('Rice', { unit: into_unit, grotti_thing_id: 'thing-1' })
    const from = kitchen.item('Ris', { unit: from_unit })
    const line = kitchen.ingredient(from.id, amount)
    const both = kitchen.heart(into.id)
    kitchen.heart(from.id, both)
    kitchen.heart(from.id)
    kitchen.tag(into.id, 'Test gluten')
    kitchen.tag(from.id, 'Test gluten')
    kitchen.tag(from.id, 'Test nuts')

    apply(thingOf({ also_ids: [from.id] }))

    return { into, from, line }
  }

  it('keeps the linked one, with every heart, allergy and meal of the other', () => {
    const { into, from, line } = merged('g', 'kg')

    expect(line()).toEqual({ item_id: into.id, name: null, unit: null, amount: 0.5 })
    expect(kitchen.hearts(into.id)).toBe(2)
    expect(kitchen.hearts(from.id)).toBe(0)
    expect(kitchen.tags(into.id)).toEqual(['Test gluten', 'Test nuts'])
    expect(kitchen.itemNow(from.id)).toMatchObject({ grotti_thing_id: null, withdrawn_at: NOW })
    expect(kitchen.itemNow(into.id).withdrawn_at).toBeNull()
  })

  it('keeps the unit of a meal’s line when its amount cannot be said in the other unit', () => {
    const { into, line } = merged('pkt', 'kg', 3)

    expect(line()).toEqual({ item_id: into.id, name: null, unit: 'pkt', amount: 3 })
  })

  it('goes on from the unit that a line kept the last time', () => {
    const { line } = merged('pkt', 'kg', 3)

    const pieces = kitchen.item('Pieces', { unit: 'pcs', grotti_thing_id: 'thing-2' })
    apply(thingOf({ id: 'thing-2', name: 'Pieces', also_ids: ['thing-1'] }))
    expect(line()).toEqual({ item_id: pieces.id, name: null, unit: 'pkt', amount: 3 })

    const packets = kitchen.item('Packets', { unit: 'pkt', grotti_thing_id: 'thing-3' })
    apply(thingOf({ id: 'thing-3', name: 'Packets', also_ids: ['thing-2'] }))
    expect(line()).toEqual({ item_id: packets.id, name: null, unit: null, amount: 3 })
  })

  it('moves a line without an amount whatever the units', () => {
    const { into, line } = merged('pkt', 'kg', null)

    expect(line()).toEqual({ item_id: into.id, name: null, unit: null, amount: null })
  })

  it('keeps the oldest that is still on the list when none is linked', () => {
    const gone = kitchen.item('Rice', { created_at: '2026-01-01T00:00:00.000Z', withdrawn_at: NOW })
    const young = kitchen.item('Riset', { created_at: '2026-03-01T00:00:00.000Z' })
    const old = kitchen.item('Ris', { created_at: '2026-02-01T00:00:00.000Z' })

    apply(thingOf({ other_names: ['Ris', 'Riset'] }))

    expect(kitchen.itemNow(old.id)).toMatchObject({ grotti_thing_id: 'thing-1', withdrawn_at: null })
    for (const { id } of [gone, young]) {
      expect(kitchen.itemNow(id)).toMatchObject({ grotti_thing_id: null, withdrawn_at: NOW })
    }
  })

  it('takes over that more is needed, unless that was said already', () => {
    const asked = { need_more_at: '2026-09-01T10:00:00.000Z', need_more_item_id: 'on-list' }
    const into = kitchen.item('Rice', { grotti_thing_id: 'thing-1' })
    const from = kitchen.item('Ris', asked)

    apply(thingOf({ also_ids: [from.id] }))
    expect(kitchen.itemNow(into.id)).toMatchObject(asked)
    expect(kitchen.itemNow(from.id)).toMatchObject({ need_more_at: null, need_more_item_id: null })

    const third = kitchen.item('Risen', { need_more_at: NOW, need_more_item_id: 'also-on-list' })
    apply(thingOf({ also_ids: [from.id, third.id] }))
    expect(kitchen.itemNow(into.id)).toMatchObject(asked)
    expect(kitchen.itemNow(third.id)).toMatchObject({
      need_more_at: null,
      need_more_item_id: 'also-on-list',
    })
  })

  it('leaves an earlier entry on the list to the one that has it', () => {
    const into = kitchen.item('Rice', { grotti_thing_id: 'thing-1', need_more_item_id: 'taken-back' })
    const from = kitchen.item('Ris', { need_more_at: NOW, need_more_item_id: 'on-list' })

    apply(thingOf({ also_ids: [from.id] }))

    expect(kitchen.itemNow(into.id)).toMatchObject({ need_more_at: NOW, need_more_item_id: 'taken-back' })
    expect(kitchen.itemNow(from.id)).toMatchObject({ need_more_at: null, need_more_item_id: 'on-list' })
  })

  it('leaves the merged one withdrawn when the thing is read again', () => {
    const { into, from } = merged('g', 'kg')
    const before = kitchen.itemNow(from.id)

    apply(thingOf({ also_ids: [from.id], seq: 9 }))

    expect(kitchen.itemNow(from.id)).toEqual(before)
    expect(kitchen.itemNow(into.id).grotti_seq).toBe(9)
  })

  it('finds a name of its own for the one it unlinks, when the name is taken', () => {
    kitchen.item('Ris', { withdrawn_at: NOW })
    kitchen.item('Rice', { grotti_thing_id: 'thing-1' })
    const from = kitchen.item('Ris', { grotti_thing_id: 'thing-2' })

    apply(thingOf({ also_ids: ['thing-2'] }))

    expect(kitchen.itemNow(from.id)).toMatchObject({ name: 'Ris (2)', grotti_thing_id: null })
  })
})

describe('the whole pantry', () => {
  it('links a room of the same name, adds the others, and puts them in Grotti’s order', () => {
    const cellar = kitchen.room('cellar')

    applyAll({ places: [{ id: 'shelf', name: 'Shelf', room: 'Hallway' }, KITCHEN, CELLAR] })

    expect(kitchen.rooms()).toMatchObject([
      { order: 0, name: 'Hallway, Shelf', grotti_place_id: 'shelf' },
      { order: 1, name: 'Kitchen' },
      { order: 2, id: cellar.id, name: 'Cellar', grotti_place_id: 'place-cellar' },
    ])
  })

  it('names a place once when its room has the same name', () => {
    applyAll({ places: [{ id: 'k', name: 'Kitchen', room: 'kitchen ' }] })

    expect(kitchen.rooms().map(({ name }) => name)).toEqual(['Kitchen'])
  })

  it('renames a linked room, also when two of them swap names', () => {
    const [one, other] = [kitchen.room('Kitchen'), kitchen.room('Cellar')]
    applyAll({ places: [KITCHEN, CELLAR] })

    applyAll({
      places: [
        { ...KITCHEN, name: 'Cellar' },
        { ...CELLAR, name: 'Kitchen' },
      ],
    })

    expect(kitchen.rooms()).toMatchObject([
      { id: one.id, name: 'Cellar' },
      { id: other.id, name: 'Kitchen' },
    ])
  })

  it('removes a linked room that is gone, with what was listed there, and keeps one of its own', () => {
    const rice = kitchen.item('Rice', { withdrawn_at: NOW })
    applyAll({ places: [KITCHEN, CELLAR] })
    const [, cellar] = kitchen.rooms()
    kitchen.put(rice.id, cellar?.id ?? '', 'R2')
    kitchen.room('Shed')

    applyAll({ places: [KITCHEN] })

    expect(kitchen.rooms().map(({ name, order }) => [name, order])).toEqual([
      ['Kitchen', 0],
      ['Shed', 1],
    ])
    expect(kitchen.placesOf(rice.id)).toEqual([])
  })

  it('withdraws a linked item that is not there, and leaves an unlinked and a newer one', () => {
    const gone = kitchen.item('Gone', { grotti_thing_id: 'gone', grotti_seq: 50 })
    const newer = kitchen.item('Newer', { grotti_thing_id: 'newer', grotti_seq: 101 })
    const own = kitchen.item('Own')
    const kept = kitchen.item('Kept', { grotti_thing_id: 'old-id' })

    applyAll({ things: [thingOf({ name: 'Kept', also_ids: ['old-id'] })], seen: 100 })

    expect(kitchen.itemNow(gone.id).withdrawn_at).toBe(NOW)
    for (const { id } of [newer, own, kept]) expect(kitchen.itemNow(id).withdrawn_at).toBeNull()
  })

  it('changes nothing when one thing cannot be saved', () => {
    kitchen.item('Rice', { grotti_thing_id: 'thing-1' })

    expect(() =>
      applyAll({ places: [KITCHEN], things: [thingOf({ name: 'Ris' }), thingOf({ id: 'x', name: ' ' })] }),
    ).toThrow()

    expect(kitchen.items().map(({ name }) => name)).toEqual(['Rice'])
    expect(kitchen.rooms()).toHaveLength(0)
  })
})
