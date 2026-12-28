import type { PantryItem } from '@sage-burner/shared'
import type { FastifyInstance } from 'fastify'

import {
  eventPantryResponseSchema,
  pantryItemResponseSchema,
  pantryListResponseSchema,
  pantryPlacesResponseSchema,
} from '@sage-burner/shared'
import Fastify from 'fastify'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { FakeGrotti } from '../grotti/fake.testing.ts'
import type { Kitchen } from '../grotti/kitchen.testing.ts'
import type { GrottiLink } from '../grotti/setting.ts'

import { createSessions } from '../auth/session.ts'
import { SESSION_COOKIE } from '../auth/viewer.ts'
import { accountRole } from '../db/schema.ts'
import { createGrottiApi } from '../grotti/api.ts'
import { createFakeGrotti } from '../grotti/fake.testing.ts'
import { BURN, NOW, now, openKitchen } from '../grotti/kitchen.testing.ts'
import { movePantry } from '../grotti/move.ts'
import { grottiSettingFor, keepsPantry } from '../grotti/setting.ts'
import { syncPantry } from '../grotti/sync.ts'
import { registerPantryPlaceRoutes } from './pantry-places.ts'
import { registerPantryRoutes } from './pantry.ts'

const SESSION = { secret: 'p'.repeat(40), now, ttlSeconds: 3600 }

let is_late = false
let kitchen: Kitchen
let fake: FakeGrotti
let app: FastifyInstance
let kim: { id: string; cookie: string }

const linkTo = (): GrottiLink => {
  const at = { api: createGrottiApi(fake.ask), household_id: 'house' }

  return {
    working: async () => (keepsPantry(await grottiSettingFor(kitchen.db)) ? at : undefined),
    refresh: async () => {
      if (keepsPantry(await grottiSettingFor(kitchen.db))) await syncPantry(kitchen.work(at))

      return !is_late
    },
  }
}

const send = (method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT', url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie: kim.cookie }, payload })

const itemIn = (answer: { json: () => unknown; statusCode: number }): PantryItem =>
  pantryItemResponseSchema.parse(answer.json()).item

const move = async () => {
  kitchen.connect()
  const at = { api: createGrottiApi(fake.ask), household_id: 'house' }
  const moved = await movePantry({ ...kitchen.work(at), report: () => undefined })
  if (!moved.ok) throw new Error(moved.problem)
  fake.asked.length = 0
}

const written = () =>
  fake.asked
    .filter(({ method }) => method !== 'GET')
    .map(({ method, path, body }) => ({ method, path, body }))

const thing = (id: string) => {
  const found = fake.things.find((one) => one.id === id || one.also_ids.includes(id))
  if (found === undefined) throw new Error('not in Grotti')

  return found
}

const roomNamed = (name: string) => {
  const found = kitchen.rooms().find((one) => one.name === name)
  if (found === undefined) throw new Error(`no ${name}`)

  return found
}

const BY = () => ({ id: kim.id, name: 'Kim' })

beforeEach(async () => {
  is_late = false
  kitchen = openKitchen()
  fake = createFakeGrotti()
  const id = kitchen.person('Kim')
  for (const role of ['admin', 'member'] as const) {
    kitchen.db.insert(accountRole).values({ account_id: id, role }).run()
  }
  const sessions = createSessions(SESSION)
  kim = { id, cookie: `${SESSION_COOKIE}=${sessions.issue(id)}` }

  app = Fastify()
  const deps = { db: kitchen.db, sessions, now, grotti: linkTo() }
  registerPantryRoutes(app, deps)
  registerPantryPlaceRoutes(app, deps)
  for (const name of ['Cellar', 'Hallway']) kitchen.room(name)
})

afterEach(async () => {
  await app.close()
  kitchen.handle.close()
})

describe('reading the pantry that Grotti keeps', () => {
  it('has what changed in Grotti, how much in each room, and where it comes from', async () => {
    const rice = kitchen.item('Rice')
    await move()
    fake.count(thing(rice.id), {
      place_id: roomNamed('Cellar').grotti_place_id,
      amount: 500,
      unit: 'g',
      acting_for: { id: 'r', name: 'Robin' },
    })

    const { items, grotti } = pantryListResponseSchema.parse((await send('GET', '/api/pantry')).json())

    expect(grotti).toEqual({ address: 'https://grotti.example', read_at: NOW, trouble: null })
    expect(items).toMatchObject([
      {
        stock_level: 'some',
        stock_amount: 0.5,
        counted_by: null,
        counted_by_name: 'Robin',
        counts: [
          { place_id: roomNamed('Cellar').id, level: 'some', amount: 0.5, said: '500 g', by_name: 'Robin' },
        ],
      },
    ])
  })

  it('says so when Grotti took too long to answer', async () => {
    kitchen.item('Rice')
    await move()
    is_late = true

    const answer = pantryListResponseSchema.parse((await send('GET', '/api/pantry')).json())
    expect(answer.grotti?.trouble).toBe('unreachable')
    expect(answer.items).toHaveLength(1)
  })

  it('says every amount also when they cannot be added up', async () => {
    const at = { by_name: 'Kim', at: NOW }
    const amounts = [
      { amount: 2, unit: 'pkt' },
      { amount: 1, unit: 'kg' },
    ]
    kitchen.item('Rice', { counts: [{ place_id: null, level: 'some', amounts, ...at }] })
    kitchen.item('Salt', { counts: [{ place_id: null, level: 'some', amounts: [], ...at }] })

    const { items } = pantryListResponseSchema.parse((await send('GET', '/api/pantry')).json())

    expect(items.flatMap(({ counts }) => counts)).toMatchObject([
      { amount: null, said: '2 pkt + 1 kg' },
      { amount: null, said: '' },
    ])
  })

  it('reads the changes for a burn’s pantry and for the rooms too', async () => {
    await move()
    fake.addThing('New')
    fake.addPlace('Shed')

    const burn = await send('GET', `/api/events/${BURN}/pantry`)
    expect(eventPantryResponseSchema.parse(burn.json()).items).toMatchObject([
      { name: 'New', unchecked: true, hearts: { count: 0 } },
    ])

    fake.addPlace('Attic')
    const rooms = await send('GET', '/api/pantry-places')
    expect(
      pantryPlacesResponseSchema
        .strict()
        .parse(rooms.json())
        .places.map(({ name }) => name),
    ).toEqual(['Cellar', 'Hallway', 'Shed', 'Attic'])
    expect(JSON.stringify(rooms.json())).not.toContain('grotti')
  })

  it('answers with the copy when Grotti cannot be reached', async () => {
    kitchen.item('Rice')
    await move()
    fake.breaks('unreachable')

    const answer = await send('GET', '/api/pantry')

    expect(answer.statusCode).toBe(200)
    expect(answer.json().items).toHaveLength(1)
  })

  it('has no Grotti to speak of when nobody connected it', async () => {
    kitchen.item('Rice')

    const { items, grotti } = pantryListResponseSchema.parse((await send('GET', '/api/pantry')).json())

    expect(grotti).toBeNull()
    expect(items).toMatchObject([{ counts: [], unchecked: false }])
  })
})

describe('counting', () => {
  it('counts in Grotti, in the member’s name, and in the room that was said', async () => {
    const rice = kitchen.item('Rice')
    kitchen.put(rice.id, roomNamed('Cellar').id, 'R2')
    kitchen.put(rice.id, roomNamed('Hallway').id)
    await move()

    const place_id = roomNamed('Cellar').id
    const answer = await send('PUT', `/api/pantry/${rice.id}/stock`, { level: 'some', amount: 3, place_id })

    expect(itemIn(answer)).toMatchObject({ stock_amount: 3, counted_by_name: 'Kim' })
    expect(written()).toEqual([
      {
        method: 'PUT',
        path: `/api/things/${rice.id}/stock`,
        body: {
          place_id: roomNamed('Cellar').grotti_place_id,
          level: 'some',
          amount: 3,
          unit: 'kg',
          acting_for: BY(),
        },
      },
    ])
    expect(kitchen.placesOf(rice.id)).toEqual([
      { name: 'Cellar', spot: 'R2' },
      { name: 'Hallway', spot: '' },
    ])
  })

  it('counts in its only room, or without one when it is in none, when no room was said', async () => {
    const [rice, salt] = [kitchen.item('Rice'), kitchen.item('Salt')]
    kitchen.put(rice.id, roomNamed('Cellar').id)
    await move()

    for (const { id } of [rice, salt]) {
      await send('PUT', `/api/pantry/${id}/stock`, { level: 'plenty', amount: null })
    }

    expect(thing(rice.id).stock).toMatchObject([
      { place_id: roomNamed('Cellar').grotti_place_id, level: 'plenty' },
    ])
    expect(thing(salt.id).stock).toMatchObject([{ place_id: null, level: 'plenty' }])
  })

  it('has to know the room when there are several, and one that exists', async () => {
    const rice = kitchen.item('Rice')
    for (const name of ['Cellar', 'Hallway']) kitchen.put(rice.id, roomNamed(name).id)
    await move()

    const count = (place_id?: string) =>
      send('PUT', `/api/pantry/${rice.id}/stock`, { level: 'out', amount: null, place_id })

    expect((await count()).statusCode).toBe(400)
    expect((await count(randomUUID())).statusCode).toBe(400)
    expect(written()).toEqual([])
    expect((await count(roomNamed('Cellar').id)).statusCode).toBe(200)
  })

  it('has to know the room when some of it is in one and some in none', async () => {
    const rice = kitchen.item('Rice')
    kitchen.put(rice.id, roomNamed('Cellar').id)
    await move()
    fake.count(thing(rice.id), { level: 'plenty' })
    await send('GET', '/api/pantry')

    const answer = await send('PUT', `/api/pantry/${rice.id}/stock`, { level: 'out', amount: null })

    expect(answer.statusCode).toBe(400)
  })

  it('clears a count as “not counted”', async () => {
    const rice = kitchen.item('Rice', { stock_level: 'plenty', counted_at: NOW })
    await move()

    const answer = await send('PUT', `/api/pantry/${rice.id}/stock`, { level: null, amount: null })

    expect(itemIn(answer)).toMatchObject({ stock_level: null, counted_by_name: null, counted_at: null })
    expect(written()).toMatchObject([{ body: { level: 'not_counted' } }])
  })

  it('has nothing to count that is withdrawn or not there', async () => {
    const rice = kitchen.item('Rice', { withdrawn_at: NOW })
    await move()

    for (const id of [rice.id, randomUUID()]) {
      const answer = await send('PUT', `/api/pantry/${id}/stock`, { level: 'out', amount: null })
      expect(answer.statusCode).toBe(404)
    }
    expect(written()).toEqual([])
  })

  it('without Grotti forgets the counts that an earlier one left', async () => {
    const rice = kitchen.item('Rice', {
      counts: [{ place_id: null, level: 'plenty', amounts: [], by_name: 'Robin', at: NOW }],
      stock_level: 'plenty',
      counted_by_said: 'Robin',
    })

    const answer = await send('PUT', `/api/pantry/${rice.id}/stock`, { level: 'out', amount: null })

    expect(itemIn(answer)).toMatchObject({ stock_level: 'out', counts: [], counted_by: kim.id })
    expect(kitchen.itemNow(rice.id).counted_by_said).toBeNull()
  })

  it('without Grotti changes only the room that was said, when an earlier one left counts', async () => {
    const [cellar, hallway] = [roomNamed('Cellar'), roomNamed('Hallway')]
    const count = {
      level: 'some' as const,
      amounts: [{ amount: 2, unit: 'kg' }],
      by_name: 'Robin',
      at: '2026-01-01T00:00:00.000Z',
    }
    const rice = kitchen.item('Rice', {
      counts: [cellar, hallway].map(({ id }) => ({ ...count, place_id: id })),
      stock_level: 'some',
      stock_amount: 4,
    })

    const body = { level: 'some', amount: 5, place_id: hallway.id }
    const answer = await send('PUT', `/api/pantry/${rice.id}/stock`, body)

    expect(itemIn(answer)).toMatchObject({ stock_amount: 7, counted_by_name: 'Kim', counted_at: NOW })
    expect(itemIn(answer).counts).toMatchObject([
      { place_id: cellar.id, amount: 2, by_name: 'Robin' },
      { place_id: hallway.id, amount: 5, by_name: 'Kim' },
    ])
  })
})

describe('where a thing is', () => {
  const inCellar = async () => {
    const rice = kitchen.item('Rice')
    kitchen.put(rice.id, roomNamed('Cellar').id, 'R2')
    await move()

    return { rice, cellar: roomNamed('Cellar') }
  }

  it('sends the new spot with what is counted there now, read afresh', async () => {
    const { rice, cellar } = await inCellar()
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, amount: 2, unit: 'pkt' })

    const answer = await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R3' })

    expect(itemIn(answer).places).toEqual([{ place_id: cellar.id, name: 'Cellar', spot: 'R3' }])
    expect(written()).toMatchObject([
      { body: { level: 'some', amount: 2, unit: 'pkt', spot: 'R3', acting_for: BY() } },
    ])
  })

  it('writes no spot when it cannot first read what is there now', async () => {
    const { rice, cellar } = await inCellar()
    fake.isSilentOn('GET', /things/u)

    const answer = await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R3' })

    expect(answer.statusCode).toBe(503)
    expect(written()).toEqual([])
  })

  it('puts it in a new room, where nobody has counted', async () => {
    const { rice } = await inCellar()
    const hallway = roomNamed('Hallway')

    const answer = await send('PUT', `/api/pantry/${rice.id}/places/${hallway.id}`, { spot: '' })

    expect(itemIn(answer).places.map(({ name }) => name)).toEqual(['Cellar', 'Hallway'])
    expect(written()).toMatchObject([
      { body: { place_id: hallway.grotti_place_id, level: 'not_counted', spot: '' } },
    ])
  })

  it.each([
    ['an amount', { level: 'some', amount: 5, unit: 'kg' }, { stock_level: 'some', stock_amount: 5 }],
    ['that there is some', { level: 'some' }, { stock_level: 'some', stock_amount: null }],
    ['that there is plenty', { level: 'plenty' }, { stock_level: 'plenty' }],
    ['that it is out', { level: 'out' }, { stock_level: 'out' }],
    ['that nobody has counted', { level: 'not_counted' }, { stock_level: null }],
  ])('takes %s along to the room it gets instead', async (_what, count, held) => {
    const { rice, cellar } = await inCellar()
    const hallway = roomNamed('Hallway')
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, ...count })

    const url = `/api/pantry/${rice.id}/places/${hallway.id}`
    const answer = await send('PUT', url, { spot: '', from: cellar.id })

    expect(itemIn(answer)).toMatchObject({
      ...held,
      places: [{ name: 'Hallway', spot: '' }],
      counts: [{ place_id: hallway.id }],
    })
    fake.startsOver()
    await send('GET', '/api/pantry')
    expect(kitchen.itemNow(rice.id)).toMatchObject(held)
    expect(kitchen.placesOf(rice.id)).toEqual([{ name: 'Hallway', spot: '' }])
  })

  it('takes amounts along that have no sum, beside what is in the other room', async () => {
    const { rice, cellar } = await inCellar()
    const hallway = roomNamed('Hallway')
    fake.count(thing(rice.id), { place_id: hallway.grotti_place_id, amount: 2, unit: 'kg' })
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, amount: 1, unit: 'kg' })
    fake.putIn(thing(rice.id), cellar.grotti_place_id, 3, 'pkt')

    const url = `/api/pantry/${rice.id}/places/${hallway.id}`
    const answer = await send('PUT', url, { spot: 'top', from: cellar.id })

    expect(itemIn(answer).places).toMatchObject([{ name: 'Hallway', spot: 'top' }])
    expect(itemIn(answer).counts).toMatchObject([
      { place_id: hallway.id, said: '3 kg + 3 pkt', by_name: 'Kim' },
    ])
  })

  it('is in both rooms while the count has not been moved, and moves it when asked again', async () => {
    const { rice, cellar } = await inCellar()
    const hallway = roomNamed('Hallway')
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, amount: 5, unit: 'kg' })
    const put = () =>
      send('PUT', `/api/pantry/${rice.id}/places/${hallway.id}`, { spot: 'top', from: cellar.id })

    fake.isSilentOn('POST', /move/u)
    expect((await put()).statusCode).toBe(503)
    expect(kitchen.placesOf(rice.id)).toHaveLength(2)
    expect(kitchen.itemNow(rice.id).stock_amount).toBe(5)

    fake.isSilentOn('POST', /nothing/u)
    expect(itemIn(await put())).toMatchObject({ stock_amount: 5, places: [{ name: 'Hallway', spot: 'top' }] })
  })

  it('takes nothing along from a room it is not in, or does not know', async () => {
    const { rice, cellar } = await inCellar()
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, amount: 5, unit: 'kg' })
    const [hallway, attic] = [roomNamed('Hallway'), kitchen.room('Attic')]
    const put = (from: string) =>
      send('PUT', `/api/pantry/${rice.id}/places/${hallway.id}`, { spot: '', from })

    expect((await put(randomUUID())).statusCode).toBe(404)
    expect(written()).toEqual([])
    expect(itemIn(await put(attic.id)).counts).toMatchObject([
      { place_id: cellar.id, amount: 5 },
      { place_id: hallway.id, level: null },
    ])
  })

  it.each([
    ['some', 5, { stock_level: 'some', stock_amount: 5 }],
    ['out', null, { stock_level: 'out', stock_amount: null }],
  ] as const)(
    'puts what was counted without a room in the first room it gets, when that is %s',
    async (stock_level, stock_amount, held) => {
      const rice = kitchen.item('Rice', { stock_level, stock_amount, counted_at: NOW })
      await move()
      const cellar = roomNamed('Cellar')

      const placed = await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: '' })
      expect(itemIn(placed)).toMatchObject({ ...held, places: [{ name: 'Cellar' }] })
      expect(itemIn(placed).counts).toHaveLength(1)

      const body = { level: 'some', amount: 5, place_id: cellar.id }
      const counted = await send('PUT', `/api/pantry/${rice.id}/stock`, body)
      expect(itemIn(counted).stock_amount).toBe(5)
    },
  )

  it.each([
    ['the count could not be moved', 'POST', /move/u, false],
    ['no answer came about the room', 'PUT', /stock/u, true],
    ['no answer came about the count', 'POST', /move/u, true],
  ])('puts what was counted without a room there when asked again after %s', async (_what, ...silent) => {
    const rice = kitchen.item('Rice', { stock_level: 'some', stock_amount: 5, counted_at: NOW })
    await move()
    const cellar = roomNamed('Cellar')
    const put = () => send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R2' })

    fake.isSilentOn(...silent)
    expect((await put()).statusCode).toBe(503)

    fake.isSilentOn('POST', /nothing/u)
    expect(itemIn(await put()).counts).toMatchObject([{ place_id: cellar.id, amount: 5 }])
  })

  it('is still out in the room it gets when it was out in the one it left', async () => {
    const { rice, cellar } = await inCellar()
    const hallway = roomNamed('Hallway')

    await send('DELETE', `/api/pantry/${rice.id}/places/${cellar.id}`)
    const placed = await send('PUT', `/api/pantry/${rice.id}/places/${hallway.id}`, { spot: '' })

    expect(itemIn(placed)).toMatchObject({ stock_level: 'out', places: [{ name: 'Hallway' }] })
  })

  it('says nothing about a room it gets beside the one it is out in', async () => {
    const { rice, cellar } = await inCellar()
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, level: 'out' })
    const hallway = roomNamed('Hallway')

    const placed = await send('PUT', `/api/pantry/${rice.id}/places/${hallway.id}`, { spot: '' })

    expect(itemIn(placed).counts).toMatchObject([
      { place_id: cellar.id, level: 'out' },
      { place_id: hallway.id, level: null },
    ])
  })

  it('leaves what was counted without a room when its only room has a count', async () => {
    const { rice, cellar } = await inCellar()
    fake.count(thing(rice.id), { amount: 2, unit: 'kg' })
    fake.count(thing(rice.id), { place_id: cellar.grotti_place_id, amount: 3, unit: 'kg' })

    const placed = await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R3' })

    expect(itemIn(placed).counts.map(({ place_id, amount }) => [place_id, amount])).toEqual(
      expect.arrayContaining([
        [null, 2],
        [cellar.id, 3],
      ]),
    )
  })

  it('is only counted in the room it gets when nobody has counted it without one', async () => {
    const rice = kitchen.item('Rice')
    await move()
    fake.count(thing(rice.id), { level: 'not_counted' })
    fake.count(thing(rice.id), { place_id: roomNamed('Hallway').grotti_place_id, level: 'out' })
    const cellar = roomNamed('Cellar')

    const placed = await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: '' })

    expect(itemIn(placed).counts).toMatchObject([{ place_id: cellar.id, level: null }])
  })

  it('leaves what was counted without a room when the thing is in a room already', async () => {
    const { rice } = await inCellar()
    fake.count(thing(rice.id), { amount: 2, unit: 'kg' })

    const url = `/api/pantry/${rice.id}/places/${roomNamed('Hallway').id}`

    const { counts } = itemIn(await send('PUT', url, { spot: '' }))
    expect(counts).toHaveLength(3)
    expect(counts.filter(({ level }) => level !== null)).toMatchObject([{ place_id: null, amount: 2 }])
  })

  it('without Grotti takes it out of the room it was in', async () => {
    const rice = kitchen.item('Rice')
    const [cellar, hallway] = [roomNamed('Cellar'), roomNamed('Hallway')]
    kitchen.put(rice.id, cellar.id)

    await send('PUT', `/api/pantry/${rice.id}/places/${hallway.id}`, { spot: 'top', from: cellar.id })

    expect(kitchen.placesOf(rice.id)).toEqual([{ name: 'Hallway', spot: 'top' }])
  })

  it('sends nothing when it is there already', async () => {
    const { rice, cellar } = await inCellar()

    expect((await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R2' })).statusCode).toBe(
      200,
    )
    expect(written()).toEqual([])
  })

  it('sends several amounts as their sum, and says no when they have none', async () => {
    const { rice, cellar } = await inCellar()
    const stock = thing(rice.id).stock[0]
    const holds = (...amounts: { amount: number; unit: string }[]) => {
      Object.assign(stock ?? {}, { level: 'some', amounts, counted_at: NOW })
      fake.touched(thing(rice.id))
    }

    holds({ amount: 1, unit: 'kg' }, { amount: 500, unit: 'g' })
    await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R3' })
    expect(written()).toMatchObject([{ body: { level: 'some', amount: 1.5, unit: 'kg' } }])

    holds({ amount: 1, unit: 'kg' }, { amount: 2, unit: 'pkt' })
    const refused = await send('PUT', `/api/pantry/${rice.id}/places/${cellar.id}`, { spot: 'R4' })
    expect(refused.statusCode).toBe(409)
    expect(refused.json()).toMatchObject({ error: 'count_first' })
    expect(written()).toHaveLength(1)
  })

  it('takes it out of a room, and it stays out when it is read again', async () => {
    const { rice, cellar } = await inCellar()

    const answer = await send('DELETE', `/api/pantry/${rice.id}/places/${cellar.id}`)

    expect(answer.statusCode).toBe(204)
    expect(written()).toMatchObject([
      { body: { place_id: cellar.grotti_place_id, level: 'out', spot: '', acting_for: BY() } },
    ])
    expect(kitchen.placesOf(rice.id)).toEqual([])

    fake.startsOver()
    await send('GET', '/api/pantry')
    expect(kitchen.placesOf(rice.id)).toEqual([])
    expect(kitchen.itemNow(rice.id)).toMatchObject({ stock_level: 'out', withdrawn_at: null })
  })

  it('takes a merged one out of a room that only the other one was in', async () => {
    fake.addThing('Rice').other_names.push('Ris')
    const old = kitchen.item('Ris', { created_at: '2026-01-01T00:00:00.000Z' })
    const young = kitchen.item('Rice', { stock_level: 'out', counted_at: NOW })
    kitchen.put(young.id, roomNamed('Cellar').id)
    await move()
    expect(kitchen.placesOf(old.id)).toEqual([{ name: 'Cellar', spot: '' }])

    await send('DELETE', `/api/pantry/${old.id}/places/${roomNamed('Cellar').id}`)

    expect(kitchen.placesOf(old.id)).toEqual([])
  })

  it('has nothing to say to Grotti about a room it is not in', async () => {
    const { rice } = await inCellar()

    const answer = await send('DELETE', `/api/pantry/${rice.id}/places/${roomNamed('Hallway').id}`)

    expect(answer.statusCode).toBe(204)
    expect(written()).toEqual([])
  })
})

describe('adding a thing', () => {
  it('adds it in Grotti with its rooms, and here with its kind, unit and id', async () => {
    await move()
    const [cellar, hallway] = [roomNamed('Cellar'), roomNamed('Hallway')]

    const answer = await send('POST', '/api/admin/pantry', {
      name: 'Rice',
      kind: 'breakfast',
      unit: 'kg',
      note: 'Brown',
      places: [{ place_id: cellar.id, spot: 'R2' }, { place_id: hallway.id }],
    })

    expect(answer.statusCode).toBe(201)
    const item = itemIn(answer)
    expect(item).toMatchObject({ kind: 'breakfast', unit: 'kg', note: 'Brown', unchecked: false })
    expect(item.places.map(({ name, spot }) => [name, spot])).toEqual([
      ['Cellar', 'R2'],
      ['Hallway', ''],
    ])
    expect(fake.things).toMatchObject([{ id: item.id, name: 'Rice', note: 'Brown' }])
    expect(written().map(({ body }) => body)).toMatchObject([
      { acting_for: BY() },
      { level: 'not_counted', spot: 'R2', acting_for: BY() },
      { level: 'not_counted', spot: '', acting_for: BY() },
    ])
  })

  it('refuses a name that is taken here', async () => {
    kitchen.item('Rice')
    await move()

    expect((await send('POST', '/api/admin/pantry', { name: ' rice', kind: 'spice' })).statusCode).toBe(409)
    expect(written()).toEqual([])
  })

  it('takes up the one that Grotti knows by another name, with its unit and its allergies', async () => {
    const rice = kitchen.item('Rice', { kind: 'breakfast' })
    kitchen.tag(rice.id, 'Test gluten')
    await move()
    thing(rice.id).other_names.push('Ris')

    const answer = await send('POST', '/api/admin/pantry', { name: 'Ris', kind: 'spice', unit: 'g' })

    expect(answer.statusCode).toBe(201)
    expect(itemIn(answer)).toMatchObject({
      id: rice.id,
      name: 'Rice',
      kind: 'breakfast',
      unit: 'kg',
      allergies: [{ label: 'Test gluten' }],
    })
    expect(kitchen.items()).toHaveLength(1)
  })

  it('makes up its mind about one that came from Grotti and nobody has looked at', async () => {
    await move()
    const ris = fake.addThing('Rice')
    fake.count(ris, { level: 'some', amount: 2, unit: 'kg' })
    ris.other_names.push('Ris')

    const answer = await send('POST', '/api/admin/pantry', { name: 'Ris', kind: 'spice', unit: 'g' })

    expect(itemIn(answer)).toMatchObject({ kind: 'spice', unit: 'g', stock_amount: 2000, unchecked: false })
  })

  it('keeps a thing that was added before the connection broke, and says that its room was not', async () => {
    await move()
    const ask = fake.ask
    const flaky = createGrottiApi(async (asking) =>
      asking.path.endsWith('/stock') ? { ok: false, why: 'unreachable' } : await ask(asking),
    )
    const server = Fastify()
    registerPantryRoutes(server, {
      db: kitchen.db,
      sessions: createSessions(SESSION),
      now,
      grotti: { ...linkTo(), working: async () => ({ api: flaky, household_id: 'house' }) },
    })

    const answer = await server.inject({
      method: 'POST',
      url: '/api/admin/pantry',
      headers: { cookie: kim.cookie },
      payload: { name: 'Ris', kind: 'spice', places: [{ place_id: roomNamed('Cellar').id }] },
    })

    expect(answer.statusCode).toBe(503)
    expect(kitchen.items()).toMatchObject([{ name: 'Ris', kind: 'spice' }])
    expect(kitchen.placesOf(kitchen.items()[0]?.id ?? '')).toEqual([])
    await server.close()
  })
})

describe('changing a thing', () => {
  it('sends the name and note, and keeps the kind, unit and allergies here', async () => {
    const rice = kitchen.item('Rice', {
      unchecked: true,
      stock_level: 'some',
      stock_amount: 2,
      counted_at: NOW,
    })
    await move()

    const answer = await send('PATCH', `/api/admin/pantry/${rice.id}`, {
      name: 'Ris',
      note: 'Brown',
      kind: 'spice',
      unit: 'g',
    })

    expect(itemIn(answer)).toMatchObject({
      name: 'Ris',
      note: 'Brown',
      kind: 'spice',
      unit: 'g',
      stock_amount: 2000,
      unchecked: false,
    })
    expect(written()).toEqual([
      {
        method: 'PATCH',
        path: `/api/things/${rice.id}`,
        body: { name: 'Ris', note: 'Brown', acting_for: BY() },
      },
    ])
  })

  it('sends nothing about what is only here', async () => {
    const rice = kitchen.item('Rice')
    kitchen.put(rice.id, roomNamed('Cellar').id, 'R2')
    await move()

    const answer = await send('PATCH', `/api/admin/pantry/${rice.id}`, {
      name: 'Rice',
      note: '',
      kind: 'spice',
    })

    expect(itemIn(answer).kind).toBe('spice')
    expect(written()).toEqual([])
  })

  it('takes no rooms, since each is written by itself', async () => {
    const rice = kitchen.item('Rice')
    await move()
    const places = [{ place_id: roomNamed('Hallway').id, spot: 'bucket' }]

    const answer = await send('PATCH', `/api/admin/pantry/${rice.id}`, { kind: 'spice', places })

    expect(answer.statusCode).toBe(400)
    expect(kitchen.itemNow(rice.id).kind).toBe('staple')
  })

  it('may be saved under its own name when Grotti has two with the same', async () => {
    const [rice, other] = [kitchen.item('Rice'), kitchen.item('Ris')]
    await move()
    thing(other.id).name = 'Rice'
    fake.touched(thing(other.id))
    await send('GET', '/api/pantry')

    const change = (name: string) => send('PATCH', `/api/admin/pantry/${rice.id}`, { name, kind: 'spice' })

    expect((await change('Rice')).statusCode).toBe(200)
    kitchen.item('Oats', { grotti_thing_id: 'oats' })
    expect((await change('oats')).statusCode).toBe(409)
  })
})

describe('taking a thing off and putting it back', () => {
  it('removes and restores it in Grotti', async () => {
    const rice = kitchen.item('Rice', { stock_level: 'plenty', counted_at: NOW })
    await move()

    expect((await send('DELETE', `/api/admin/pantry/${rice.id}`)).statusCode).toBe(204)
    expect(thing(rice.id).removed).not.toBeNull()
    expect(kitchen.itemNow(rice.id).withdrawn_at).toBe(NOW)

    const back = await send('POST', `/api/admin/pantry/${rice.id}/restore`)
    expect(itemIn(back)).toMatchObject({ withdrawn_at: null, stock_level: 'plenty' })
    expect(thing(rice.id).removed).toBeNull()
    expect(written().map(({ body }) => body)).toEqual([{ acting_for: BY() }, { acting_for: BY() }])
  })

  it('takes it off here when Grotti no longer has it', async () => {
    const rice = kitchen.item('Rice')
    await move()
    fake.things.length = 0

    expect((await send('DELETE', `/api/admin/pantry/${rice.id}`)).statusCode).toBe(204)
    expect(kitchen.itemNow(rice.id).withdrawn_at).toBe(NOW)
  })

  it('adds one that Grotti never had, or has forgotten, with its rooms and its count', async () => {
    const rice = kitchen.item('Rice', { withdrawn_at: NOW, stock_level: 'plenty', counted_at: NOW })
    kitchen.put(rice.id, roomNamed('Cellar').id, 'R2')
    const oats = kitchen.item('Oats', { withdrawn_at: NOW, grotti_thing_id: 'forgotten-long-ago' })
    await move()

    const back = await send('POST', `/api/admin/pantry/${rice.id}/restore`)
    expect(itemIn(back)).toMatchObject({
      id: rice.id,
      withdrawn_at: null,
      stock_level: 'plenty',
      places: [{ name: 'Cellar', spot: 'R2' }],
    })

    const again = await send('POST', `/api/admin/pantry/${oats.id}/restore`)
    expect(itemIn(again)).toMatchObject({ id: oats.id, withdrawn_at: null })
    expect(fake.things.map(({ name }) => name)).toEqual(['Rice', 'Oats'])
  })

  it('answers with the one it was merged into', async () => {
    fake.addThing('Rice').other_names.push('Ris')
    const old = kitchen.item('Ris', { created_at: '2026-01-01T00:00:00.000Z' })
    const young = kitchen.item('Rice')
    await move()
    expect(kitchen.itemNow(young.id).withdrawn_at).toBe(NOW)

    expect(itemIn(await send('POST', `/api/admin/pantry/${young.id}/restore`)).id).toBe(old.id)
    expect(kitchen.itemNow(young.id).withdrawn_at).toBe(NOW)
  })
})

describe('when Grotti says no', () => {
  const writes = (id: string, cellar: string, hallway: string) =>
    [
      ['PUT', `/api/pantry/${id}/stock`, { level: 'out', amount: null }],
      ['PUT', `/api/pantry/${id}/places/${hallway}`, { spot: 'R3' }],
      ['DELETE', `/api/pantry/${id}/places/${cellar}`, undefined],
      ['POST', '/api/admin/pantry', { name: 'New', kind: 'spice' }],
      ['PATCH', `/api/admin/pantry/${id}`, { name: 'Ris', kind: 'spice' }],
      ['DELETE', `/api/admin/pantry/${id}`, undefined],
    ] as const

  const state = () => [
    kitchen.items(),
    kitchen.rooms(),
    kitchen.items().map(({ id }) => kitchen.placesOf(id)),
  ]

  it.each([
    ['unreachable', 'grotti_unreachable'],
    ['stopped', 'grotti_stopped'],
  ] as const)('changes nothing here when it is %s', async (why, code) => {
    const rice = kitchen.item('Rice')
    const gone = kitchen.item('Gone', { withdrawn_at: NOW })
    kitchen.put(rice.id, roomNamed('Cellar').id, 'R2')
    await move()
    const before = state()
    fake.breaks(why)

    for (const [method, url, body] of [
      ...writes(rice.id, roomNamed('Cellar').id, roomNamed('Hallway').id),
      ['POST', `/api/admin/pantry/${gone.id}/restore`, undefined] as const,
    ]) {
      const answer = await send(method, url, body)

      expect([method, url, answer.statusCode]).toEqual([method, url, 503])
      expect(answer.json()).toMatchObject({ error: code })
    }
    expect(state()).toEqual(before)
  })
})

describe('the rooms, which are Grotti’s to change', () => {
  const tries = () =>
    [
      ['POST', '/api/admin/pantry-places', { name: 'Shed' }],
      ['PATCH', `/api/admin/pantry-places/${roomNamed('Cellar').id}`, { name: 'Källaren' }],
      ['DELETE', `/api/admin/pantry-places/${roomNamed('Hallway').id}`, undefined],
      ['PUT', '/api/admin/pantry-places/order', { ids: kitchen.rooms().map(({ id }) => id) }],
    ] as const

  it('are not changed here while Grotti keeps them', async () => {
    await move()

    for (const [method, url, body] of tries()) {
      const answer = await send(method, url, body)

      expect(answer.statusCode).toBe(409)
      expect(answer.json()).toMatchObject({ error: 'kept_in_grotti' })
    }
    expect(kitchen.rooms().map(({ name }) => name)).toEqual(['Cellar', 'Hallway'])
  })

  it('are changed here without Grotti, and no answer tells of Grotti’s ids', async () => {
    kitchen.connect()

    for (const [method, url, body] of tries().toReversed()) {
      const answer = await send(method, url, body)

      expect(answer.statusCode).toBeLessThan(300)
      expect(answer.body).not.toContain('grotti')
    }
    expect(kitchen.rooms().map(({ name }) => name)).toEqual(['Källaren', 'Shed'])
  })
})
