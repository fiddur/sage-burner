import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Ask, Asking } from './api.ts'
import type { Kitchen } from './kitchen.testing.ts'

import { account, grottiSetting, pantryItem } from '../db/schema.ts'
import { createGrottiApi } from './api.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { NOW, openKitchen } from './kitchen.testing.ts'
import { movePantry } from './move.ts'

const COUNTED = '2026-09-01T08:00:00.000Z'

let kitchen: Kitchen
let fake: ReturnType<typeof createFakeGrotti>
let reports: string[]

beforeEach(() => {
  kitchen = openKitchen()
  fake = createFakeGrotti()
  reports = []
  kitchen.connect()
})

afterEach(() => kitchen.handle.close())

const move = (ask: Ask = fake.ask) =>
  movePantry({
    ...kitchen.work({ api: createGrottiApi(ask), household_id: 'house' }),
    report: (done, total) => reports.push(`${done}/${total}`),
  })

const thingNamed = (name: string) => {
  const found = fake.things.find((thing) => thing.name === name)
  if (found === undefined) throw new Error(`no ${name} in Grotti`)

  return found
}

const stockIn = (name: string) =>
  thingNamed(name).stock.map(({ place_id, level, amounts, spot, counted_by }) => ({
    place: fake.places.find(({ id }) => id === place_id)?.name ?? null,
    level,
    amounts,
    spot,
    by: counted_by?.name,
  }))

const counted = (level: 'out' | 'plenty' | 'some', over: Partial<typeof pantryItem.$inferInsert> = {}) => ({
  stock_level: level,
  counted_at: COUNTED,
  ...over,
})

describe('moving the pantry to Grotti', () => {
  it('takes the rooms, the things, their spots and who counted them, and keeps every id here', async () => {
    const [cellar, hallway] = [kitchen.room('Cellar'), kitchen.room('Hallway')]
    const kim = kitchen.person('Kim')
    const rice = kitchen.item(
      'Rice',
      counted('some', { note: 'Brown', stock_amount: 2.5, counted_by: kim, kind: 'breakfast' }),
    )
    kitchen.put(rice.id, hallway.id, 'bucket')
    kitchen.put(rice.id, cellar.id, 'R2')
    kitchen.heart(rice.id)

    expect(await move()).toEqual({ ok: true })

    expect(fake.places.map(({ name }) => name)).toEqual(['Cellar', 'Hallway'])
    expect(thingNamed('Rice')).toMatchObject({ id: rice.id, note: 'Brown' })
    expect(stockIn('Rice')).toEqual([
      { place: 'Cellar', level: 'some', amounts: [{ amount: 2.5, unit: 'kg' }], spot: 'R2', by: 'Kim' },
      { place: 'Hallway', level: 'not_counted', amounts: [], spot: 'bucket', by: 'Organiser' },
    ])
    expect(kitchen.itemNow(rice.id)).toMatchObject({
      kind: 'breakfast',
      grotti_thing_id: rice.id,
      stock_level: 'some',
      stock_amount: 2.5,
      counted_by_said: 'Kim',
      counted_at: COUNTED,
      unchecked: false,
    })
    expect(kitchen.placesOf(rice.id)).toEqual([
      { name: 'Cellar', spot: 'R2' },
      { name: 'Hallway', spot: 'bucket' },
    ])
    expect(kitchen.hearts(rice.id)).toBe(1)
    expect(kitchen.setting()).toMatchObject({ moved_at: NOW, read_at: NOW, move_problem: null })
    expect(kitchen.setting().seen).toBeGreaterThan(0)
    expect(reports).toEqual(['0/3', '1/3', '2/3', '3/3'])
  })

  it('tells a spot of a thing nobody has counted as written when the thing was added here', async () => {
    const rice = kitchen.item('Rice', { created_at: '2026-03-04T10:00:00.000Z' })
    kitchen.put(rice.id, kitchen.room('Hallway').id, 'bucket')

    await move()

    expect(thingNamed('Rice')?.stock).toMatchObject([
      { level: 'not_counted', spot: 'bucket', counted_at: '2026-03-04T10:00:00.000Z' },
    ])
  })

  it('says that a thing is out in every room it is in', async () => {
    const rice = kitchen.item('Rice', counted('out'))
    for (const name of ['Cellar', 'Hallway']) kitchen.put(rice.id, kitchen.room(name).id)

    await move()

    expect(stockIn('Rice').map(({ place, level }) => [place, level])).toEqual([
      ['Cellar', 'out'],
      ['Hallway', 'out'],
    ])
    expect(kitchen.itemNow(rice.id).stock_level).toBe('out')
    expect(kitchen.placesOf(rice.id)).toHaveLength(2)
  })

  it('counts a thing in no room without one, and leaves an uncounted one uncounted', async () => {
    kitchen.item('Rice', counted('plenty'))
    kitchen.item('Oats')

    await move()

    expect(stockIn('Rice')).toMatchObject([{ place: null, level: 'plenty' }])
    expect(stockIn('Oats')).toEqual([])
  })

  it('says that somebody who has left counted, or whoever Grotti said the last time', async () => {
    const gone = kitchen.person('Gone')
    kitchen.item('Rice', counted('plenty', { counted_by: gone }))
    kitchen.item('Oats', counted('plenty', { counted_by_said: 'Robin' }))
    kitchen.db.delete(account).where(eq(account.id, gone)).run()

    await move()

    expect(stockIn('Rice')).toMatchObject([{ by: 'Somebody who has left' }])
    expect(stockIn('Oats')).toMatchObject([{ by: 'Robin' }])
  })

  it('sends each count of its own when an earlier Grotti left several', async () => {
    const [cellar, hallway] = [kitchen.room('Cellar'), kitchen.room('Hallway')]
    const at = { by_name: 'Robin', at: COUNTED }
    const rice = kitchen.item(
      'Rice',
      counted('plenty', {
        counts: [
          { place_id: cellar.id, level: 'plenty', amounts: [], ...at },
          {
            place_id: hallway.id,
            level: 'some',
            amounts: [
              { amount: 1, unit: 'kg' },
              { amount: 500, unit: 'g' },
            ],
            ...at,
          },
        ],
      }),
    )
    for (const { id } of [cellar, hallway]) kitchen.put(rice.id, id)

    await move()

    expect(stockIn('Rice')).toMatchObject([
      { place: 'Cellar', level: 'plenty', by: 'Robin' },
      { place: 'Hallway', level: 'some', amounts: [{ amount: 1.5, unit: 'kg' }] },
    ])
  })

  it('never sends what is withdrawn, or that more is needed', async () => {
    kitchen.item('Marmite', { withdrawn_at: NOW })
    const rice = kitchen.item('Rice', { need_more_at: NOW })

    await move()

    expect(fake.things.map(({ name }) => name)).toEqual(['Rice'])
    expect(JSON.stringify(fake.asked)).not.toMatch(/marmite|need/iu)
    expect(kitchen.itemNow(rice.id).need_more_at).toBe(NOW)
    expect(kitchen.itemNamed('Marmite')).toMatchObject([{ withdrawn_at: NOW, grotti_thing_id: null }])
  })

  it('takes more things than fit in one go', async () => {
    for (let at = 0; at < 201; at += 1) kitchen.item(`Thing ${at}`)

    await move()

    expect(fake.asked.filter(({ path }) => path.endsWith('/things'))).toHaveLength(3)
    expect(fake.things).toHaveLength(201)
    expect(kitchen.items().every(({ grotti_thing_id }) => grotti_thing_id !== null)).toBe(true)
  })
})

describe('what is in Grotti already', () => {
  it('uses a room and a thing of the same name', async () => {
    const place = fake.addPlace('cellar')
    const thing = fake.addThing('rice')
    const cellar = kitchen.room('Cellar')
    const rice = kitchen.item('Rice')

    await move()

    expect(fake.places).toHaveLength(1)
    expect(fake.things).toHaveLength(1)
    expect(kitchen.rooms()).toMatchObject([{ id: cellar.id, grotti_place_id: place.id }])
    expect(kitchen.itemNow(rice.id).grotti_thing_id).toBe(thing.id)
  })

  it('keeps a newer count there, and takes an older one over', async () => {
    const [rice, oats] = [fake.addThing('Rice'), fake.addThing('Oats')]
    fake.count(rice, { level: 'out', change: { id: 'x', made_at: '2026-09-02T08:00:00.000Z', seen: 0 } })
    fake.count(oats, { level: 'out', change: { id: 'y', made_at: '2026-08-02T08:00:00.000Z', seen: 0 } })
    const items = [kitchen.item('Rice', counted('plenty')), kitchen.item('Oats', counted('plenty'))]

    await move()

    expect(items.map(({ id }) => kitchen.itemNow(id).stock_level)).toEqual(['out', 'plenty'])
  })

  describe('when somebody has copied the pantry to Grotti by hand', () => {
    const COPIED = '2026-12-28T07:50:00.000Z'

    const copied = (place_id: string | null, amount: number, made_at = COPIED) => {
      const thing = fake.addThing('Rice')
      fake.count(thing, {
        place_id,
        level: 'some',
        amount,
        unit: 'g',
        change: { id: 'copied', made_at, seen: 0 },
      })
      const rice = kitchen.item('Rice', { ...counted('some'), stock_amount: 5, unit: 'kg' })
      kitchen.put(rice.id, kitchen.room('Cellar').id, 'R2')

      return rice.id
    }

    it('counts nothing twice in a room with the same name, and writes the spot there', async () => {
      const place = fake.addPlace('Cellar')
      const id = copied(place.id, 5000)
      await move()

      expect(fake.things).toHaveLength(1)
      expect(fake.things[0]?.stock).toMatchObject([{ place_id: place.id, spot: 'R2' }])
      expect(kitchen.itemNow(id).stock_amount).toBe(5)
    })

    it.each([
      ['another room', () => fake.addPlace('Källaren').id],
      ['no room', () => null],
    ])('counts nothing twice when it was put in %s', async (_where, placed) => {
      const id = copied(placed(), 5000)
      await move()

      expect(kitchen.itemNow(id).stock_amount).toBe(5)
    })

    it('still brings what is counted here when the household has another amount in a room of its own', async () => {
      const id = copied(fake.addPlace('Kitchen').id, 2000)
      await move()

      expect(kitchen.itemNow(id).stock_amount).toBe(7)
    })
  })

  it('does not say “not counted” in a room that Grotti has counted', async () => {
    const place = fake.addPlace('Cellar')
    fake.count(fake.addThing('Rice'), { place_id: place.id, level: 'plenty' })
    const rice = kitchen.item('Rice')
    kitchen.put(rice.id, kitchen.room('Cellar').id)

    await move()

    expect(kitchen.itemNow(rice.id).stock_level).toBe('plenty')
  })

  it('merges two items that are one thing there, with both their counts', async () => {
    const [cellar, hallway] = [kitchen.room('Cellar'), kitchen.room('Hallway')]
    fake.addThing('Rice').other_names.push('Ris')
    const old = kitchen.item('Ris', { created_at: '2026-01-01T00:00:00.000Z', ...counted('plenty') })
    const young = kitchen.item('Rice', counted('some', { stock_amount: 2 }))
    kitchen.put(old.id, cellar.id)
    kitchen.put(young.id, hallway.id)
    const line = kitchen.ingredient(young.id, 1)

    expect(await move()).toEqual({ ok: true })

    expect(stockIn('Rice')).toMatchObject([
      { place: 'Cellar', level: 'plenty' },
      { place: 'Hallway', level: 'some' },
    ])
    expect(kitchen.placesOf(old.id).map(({ name }) => name)).toEqual(['Cellar', 'Hallway'])
    expect(kitchen.itemNow(young.id)).toMatchObject({ withdrawn_at: NOW, grotti_thing_id: null })
    expect(line().item_id).toBe(old.id)
  })

  it('keeps the merged one listed where the other one was out', async () => {
    const [cellar, hallway] = [kitchen.room('Cellar'), kitchen.room('Hallway')]
    fake.addThing('Rice').other_names.push('Ris')
    const old = kitchen.item('Ris', { created_at: '2026-01-01T00:00:00.000Z', ...counted('plenty') })
    const young = kitchen.item('Rice', counted('out'))
    kitchen.put(old.id, cellar.id)
    kitchen.put(young.id, hallway.id)

    await move()

    expect(kitchen.placesOf(old.id).map(({ name }) => name)).toEqual(['Cellar', 'Hallway'])
  })

  it('gives a thing another id when its own is used in another household', async () => {
    const taken = kitchen.item('Rice', { grotti_thing_id: 'theirs', grotti_seq: 5000 })
    const oats = kitchen.item('Oats')
    const isTaken = ({ body }: Asking) => JSON.stringify(body)?.includes('"id":"theirs"') ?? false

    const answer = await move(async (asking) =>
      isTaken(asking)
        ? { ok: false, why: 'refused', status: 400, code: 'bad_request' }
        : await fake.ask(asking),
    )

    expect(answer).toEqual({ ok: true })
    expect(kitchen.itemNow(taken.id)).toMatchObject({
      name: 'Rice',
      grotti_thing_id: thingNamed('Rice').id,
      withdrawn_at: null,
    })
    expect(kitchen.itemNow(oats.id).grotti_thing_id).toBe(oats.id)
  })
})

const filled = () => {
  const [cellar, hallway] = [kitchen.room('Cellar'), kitchen.room('Hallway')]
  const kim = kitchen.person('Kim')
  const rice = kitchen.item('Rice', counted('some', { stock_amount: 2, counted_by: kim }))
  kitchen.put(rice.id, cellar.id, 'R2')
  kitchen.put(rice.id, hallway.id)
  kitchen.put(kitchen.item('Oats', counted('out')).id, hallway.id, 'bucket')
  kitchen.item('Salt')
}

const withoutSeq = <T extends { grotti_seq: number }>({ grotti_seq: _, ...item }: T) => item

const everything = () => ({
  items: kitchen.items().map(withoutSeq),
  rooms: kitchen.rooms(),
  places: kitchen.items().map(({ id }) => kitchen.placesOf(id)),
  grotti: [fake.places, fake.things.map(({ id, name, stock }) => ({ id, name, stock }))],
})

describe('moving again', () => {
  it('has the same result a second time', async () => {
    filled()
    await move()
    const before = structuredClone(everything())

    expect(await move()).toEqual({ ok: true })

    expect(everything()).toEqual(before)
  })

  it('sends a count with the same stamp when the answer was lost, so that Grotti counts it once', async () => {
    kitchen.item('Rice', counted('plenty'))
    const sent: Asking[] = []
    const stamps = () => sent.map(({ body }) => body)

    await move(async (asking) => {
      if (!asking.path.endsWith('/stock')) return await fake.ask(asking)
      sent.push(asking)

      return { ok: false, why: 'unreachable' }
    })
    await move(async (asking) => {
      if (asking.path.endsWith('/stock')) sent.push(asking)

      return await fake.ask(asking)
    })

    expect(stamps()).toHaveLength(2)
    expect(stamps()[0]).toEqual(stamps()[1])
    expect(stamps()[0]).toMatchObject({
      change: { id: expect.stringMatching(/^[0-9a-f]{60}$/u), made_at: COUNTED, seen: 0 },
    })
  })

  it('can stop after any request, and be started again with the same result', async () => {
    filled()
    const stoppedAfter = (requests: number) => {
      let left = requests

      return move(async (asking) => {
        left -= 1

        return left < 0 ? { ok: false, why: 'unreachable' } : await fake.ask(asking)
      })
    }

    let stops = 0
    while (!(await stoppedAfter(stops)).ok) stops += 1

    expect(stops).toBeGreaterThan(2)
    expect(
      kitchen.items().map(({ name, stock_level, stock_amount }) => [name, stock_level, stock_amount]),
    ).toEqual([
      ['Oats', 'out', null],
      ['Rice', 'some', 2],
      ['Salt', null, null],
    ])
    expect(kitchen.items().map(({ id }) => kitchen.placesOf(id).length)).toEqual([1, 2, 0])
    expect(fake.things).toHaveLength(3)
    expect(fake.places).toHaveLength(2)
  })

  it('sends what was added or counted here while it was moving', async () => {
    const rice = kitchen.item('Rice')
    let isFirst = true

    const answer = await move(async (asking) => {
      if (asking.path.endsWith('/pantry') && isFirst) {
        isFirst = false
        kitchen.item('Late')
        kitchen.db
          .update(pantryItem)
          .set({ stock_level: 'plenty', counted_at: NOW })
          .where(eq(pantryItem.id, rice.id))
          .run()
      }

      return await fake.ask(asking)
    })

    expect(answer).toEqual({ ok: true })
    expect(fake.things.map(({ name }) => name)).toEqual(['Rice', 'Late'])
    expect(kitchen.itemNow(rice.id).stock_level).toBe('plenty')
  })
})

describe('moving what an earlier connection left', () => {
  const again = async () => {
    kitchen.db.update(grottiSetting).set({ moved_at: null }).run()

    return await move()
  }

  const placeNamed = (name: string) => {
    const found = fake.places.find((place) => place.name === name)
    if (found === undefined) throw new Error(`no ${name} in Grotti`)

    return found.id
  }

  const riceInCellar = () => {
    const rice = kitchen.item('Rice', counted('some', { stock_amount: 2 }))
    kitchen.put(rice.id, kitchen.room('Cellar').id, 'R2')

    return rice
  }

  it('never adds up what was put in there after the count', async () => {
    const rice = riceInCellar()
    await move()
    fake.putIn(thingNamed('Rice'), placeNamed('Cellar'), 1, 'kg')
    await again()
    expect(kitchen.itemNow(rice.id).stock_amount).toBe(3)
    fake.asked.length = 0

    for (let round = 0; round < 2; round += 1) await again()

    expect(stockIn('Rice')).toMatchObject([{ amounts: [{ amount: 3, unit: 'kg' }], spot: 'R2' }])
    expect(kitchen.itemNow(rice.id).stock_amount).toBe(3)
    expect(fake.asked.filter(({ path }) => path.endsWith('/stock'))).toEqual([])
  })

  it('does not bring back what was used up there', async () => {
    const rice = riceInCellar()
    await move()
    fake.useUp(thingNamed('Rice'), placeNamed('Cellar'))
    await again()
    await again()

    expect(stockIn('Rice')).toMatchObject([{ level: 'out' }])
    expect(kitchen.itemNow(rice.id).stock_level).toBe('out')
  })

  it('sends what was counted here since then', async () => {
    const rice = riceInCellar()
    await move()
    kitchen.db
      .update(pantryItem)
      .set({ counts: [], stock_level: 'some', stock_amount: 7, counted_at: NOW })
      .where(eq(pantryItem.id, rice.id))
      .run()

    await again()

    expect(stockIn('Rice')).toMatchObject([{ amounts: [{ amount: 7, unit: 'kg' }] }])
  })

  it('leaves amounts that are not one amount as they are there, also when those here are newer', async () => {
    const cellar = kitchen.room('Cellar')
    const amounts = [
      { amount: 2, unit: 'pkt' },
      { amount: 500, unit: 'g' },
    ]
    const rice = kitchen.item(
      'Rice',
      counted('some', {
        counts: [{ place_id: cellar.id, level: 'some', amounts, by_name: 'Robin', at: NOW }],
      }),
    )
    kitchen.put(rice.id, cellar.id)
    const place = fake.addPlace('Cellar')
    fake.count(fake.addThing('Rice'), {
      place_id: place.id,
      amount: 1,
      unit: 'pkt',
      change: { id: 'x', made_at: COUNTED, seen: 0 },
    })

    await move()

    expect(stockIn('Rice')).toMatchObject([{ amounts: [{ amount: 1, unit: 'pkt' }] }])
  })

  it('tells the spot where Grotti has the thing in that room without one, and leaves its count', async () => {
    const [cellar, hallway] = [kitchen.room('Cellar'), kitchen.room('Hallway')]
    const thing = fake.addThing('Rice')
    fake.count(thing, { place_id: fake.addPlace('Cellar').id, level: 'plenty' })
    fake.count(thing, { place_id: fake.addPlace('Hallway').id, level: 'plenty', spot: 'top shelf' })
    const rice = kitchen.item('Rice', counted('some', { stock_amount: 2 }))
    kitchen.put(rice.id, cellar.id, 'R2')
    kitchen.put(rice.id, hallway.id, 'bucket')

    await move()

    expect(stockIn('Rice')).toMatchObject([
      { place: 'Cellar', level: 'plenty', spot: 'R2', by: 'Organiser' },
      { place: 'Hallway', level: 'plenty', spot: 'top shelf' },
    ])
    expect(kitchen.placesOf(rice.id)).toEqual([
      { name: 'Cellar', spot: 'R2' },
      { name: 'Hallway', spot: 'top shelf' },
    ])
  })

  describe('when it was connected before', () => {
    const amounts = [{ amount: 5, unit: 'kg' }]
    const COUNT = { level: 'some' as const, amount: 5, unit: 'kg' }
    const stamp = { id: 'x', made_at: COUNTED, seen: 0 }

    it('does not send a count again that Grotti has without a place since its room was taken away', async () => {
      const cellar = kitchen.room('Cellar', { grotti_place_id: 'taken-away' })
      const thing = fake.addThing('Rice')
      fake.count(thing, { ...COUNT, place_id: null })
      const rice = kitchen.item('Rice', {
        grotti_thing_id: thing.id,
        counts: [{ place_id: cellar.id, level: 'some', amounts, by_name: 'Kim', at: COUNTED }],
      })
      kitchen.put(rice.id, cellar.id)

      await move()

      expect(stockIn('Rice')).toMatchObject([
        { amounts },
        { place: 'Cellar', level: 'not_counted', amounts: [] },
      ])
    })

    it('does not send a count again without a place when its room was taken off the thing here', async () => {
      const thing = fake.addThing('Rice')
      const place_id = fake.addPlace('Cellar').id
      fake.count(thing, { ...COUNT, place_id, change: stamp })
      const cellar = kitchen.room('Cellar', { grotti_place_id: place_id })
      kitchen.item('Rice', {
        grotti_thing_id: thing.id,
        counts: [{ place_id: cellar.id, level: 'some', amounts, by_name: 'Kim', at: COUNTED }],
      })

      await move()

      expect(stockIn('Rice')).toMatchObject([{ place: 'Cellar', amounts }])
    })

    it('sends a count that was made in another room since', async () => {
      const thing = fake.addThing('Rice')
      const place_id = fake.addPlace('Cellar').id
      fake.count(thing, { ...COUNT, place_id, change: stamp })
      const hallway = kitchen.room('Hallway')
      const rice = kitchen.item('Rice', {
        grotti_thing_id: thing.id,
        counts: [{ place_id: hallway.id, level: 'some', amounts, by_name: 'Kim', at: NOW }],
      })
      kitchen.put(rice.id, hallway.id)

      await move()

      expect(stockIn('Rice')).toMatchObject([
        { place: 'Cellar', amounts },
        { place: 'Hallway', amounts },
      ])
    })
  })

  it('links a room to the one it added, also when somebody adds another at the same time', async () => {
    const cellar = kitchen.room('Cellar')

    await move(async (asking) => {
      if (asking.method === 'POST' && asking.path.endsWith('/places')) fake.addPlace('Attic')

      return await fake.ask(asking)
    })

    expect(kitchen.rooms().find(({ id }) => id === cellar.id)?.grotti_place_id).toBe(placeNamed('Cellar'))
    expect(kitchen.rooms().map(({ name }) => name)).toEqual(['Attic', 'Cellar'])
  })
})

describe('when it cannot be moved', () => {
  it('names the rooms that somebody else has to add', async () => {
    fake = createFakeGrotti({ role: 'member' })
    fake.addPlace('Cellar')
    for (const name of ['Cellar', 'Hallway', 'Shed']) kitchen.room(name)
    kitchen.item('Rice')

    const answer = await move()

    expect(answer).toMatchObject({ ok: false, problem: expect.stringContaining('Hallway, Shed.') })
    expect(answer).not.toMatchObject({ problem: expect.stringContaining('Cellar') })
    expect(fake.things).toHaveLength(0)
    expect(kitchen.setting().moved_at).toBeNull()
  })

  it('needs nobody who runs the household when every room is there', async () => {
    fake = createFakeGrotti({ role: 'member' })
    fake.addPlace('Cellar')
    kitchen.room('Cellar')

    expect(await move()).toEqual({ ok: true })
  })

  it('says what went wrong in words for an organiser', async () => {
    kitchen.item('Rice')

    fake.breaks('unreachable')
    expect(await move()).toMatchObject({ ok: false, problem: expect.stringContaining('not be reached') })
    fake.breaks('stopped')
    expect(await move()).toMatchObject({ ok: false, problem: expect.stringContaining('Connect it again') })
    fake.breaks(undefined)
    expect(
      await move(async (asking) =>
        asking.path.endsWith('/things')
          ? { ok: false, why: 'refused', status: 403, code: 'not_allowed' }
          : await fake.ask(asking),
      ),
    ).toEqual({ ok: false, problem: 'Grotti said no while adding Rice (403 not_allowed).' })
  })

  it('stops when Grotti was connected again meanwhile', async () => {
    const rice = kitchen.item('Rice')

    const answer = await move(async (asking) => {
      if (asking.path.endsWith('/pantry')) {
        kitchen.handle.client.exec("UPDATE grotti_setting SET household_id = 'other'")
      }

      return await fake.ask(asking)
    })

    expect(answer.ok).toBe(false)
    expect(kitchen.setting().moved_at).toBeNull()
    expect(kitchen.itemNow(rice.id).grotti_seq).toBe(0)
  })
})
