import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Ask, Asking } from './api.ts'
import type { Kitchen } from './kitchen.testing.ts'

import { account, pantryItem } from '../db/schema.ts'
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

  it('sends a count with the same stamp, so that Grotti counts it once', async () => {
    kitchen.item('Rice', counted('plenty'))
    const stamps = () => fake.asked.flatMap(({ path, body }) => (path.endsWith('/stock') ? [body] : []))

    await move(async (asking) =>
      asking.path.endsWith('/pantry') ? { ok: false, why: 'unreachable' } : await fake.ask(asking),
    )
    await move()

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
