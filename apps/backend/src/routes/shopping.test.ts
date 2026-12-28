import type { ShoppingListResponse } from '@sage-burner/shared'

import { apiRoutes } from '@sage-burner/shared'
import { asc, eq, inArray } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WithGrotti } from './grotti.testing.ts'

import { grottiList, pantryItem, pantryPlace } from '../db/schema.ts'
import { buildWithGrotti, START } from './grotti.testing.ts'

const CELLAR = '3b1f7c1a-52a0-4f6d-9a53-0a4c5f0d7e11'
const ATTIC = '7d0c2b64-9c1e-4a37-8f0b-5e2f6a1b3c22'
const NOWHERE = 'c5e8a9d0-1f2b-4c3d-8e4f-6a7b8c9d0e33'

let on: WithGrotti

beforeEach(async () => {
  on = await buildWithGrotti()
})

afterEach(async () => {
  await on.close()
})

const shopping = async (burn: string, cookie: string) =>
  (
    await on.call({ method: 'GET', path: apiRoutes.getShoppingList.path(burn) }, cookie)
  ).json<ShoppingListResponse>()

const buying = (burn: string, cookie: string, buying_for: unknown) =>
  on.call({ method: 'PUT', path: apiRoutes.setBuyingFor.path(burn) }, cookie, { buying_for })

const LATEST = 1_000_000

const ticking = (method: 'DELETE' | 'PUT', burn: string, item: string, cookie: string, seen = LATEST) =>
  on.call({ method, path: apiRoutes.tickShoppingItem.path(burn, item) }, cookie, { seen })

const clearing = (burn: string, cookie: string, item_ids: string[]) =>
  on.call({ method: 'POST', path: apiRoutes.clearShopping.path(burn) }, cookie, { item_ids, seen: LATEST })

const putting = (burn: string, cookie: string, ...items: object[]) =>
  on.call({ method: 'POST', path: apiRoutes.putShoppingAway.path(burn) }, cookie, { items, seen: LATEST })

const deedsSent = () =>
  on.server.requests.filter(({ method, url }) => method !== 'GET' && !url.endsWith('/needs'))

const lastSent = () => {
  const sent = deedsSent().at(-1)
  const body: unknown = JSON.parse(sent?.body ?? 'null')

  return { path: new URL(sent?.url ?? 'https://nowhere.example').pathname, body }
}

const stockOf = async (id: string) =>
  (await on.db.select({ amount: pantryItem.stock_amount }).from(pantryItem).where(eq(pantryItem.id, id)))[0]
    ?.amount

const stamp = async (list_id: string) => {
  const [held] = await on.db.select().from(grottiList).where(eq(grottiList.id, list_id))

  return { id: expect.any(String), made_at: START.toISOString(), seen: held?.seen }
}

const givenShopping = async () => {
  const kim = await on.someone(['member'], 'Kim')
  await on.given.connection(on.server.issue())
  const list = on.fake.addList('Food')
  const burn = await on.given.burn()
  await on.given.tied(burn, list.id, 4)
  const thing = on.fake.addThing('Lanterns')
  const id = await on.given.thing('Lanterns', { grotti_thing_id: thing.id })
  await on.given.line(await on.given.sitting(burn), { pantry_item_id: id })
  const shown = await shopping(burn, kim.cookie)
  const item = shown.list?.items[0]?.id ?? ''

  return { kim, list, burn, id, item, shown, thing }
}

const givenCart = async () => {
  const { burn, item, id, kim, list } = await givenShopping()
  const [cellar, attic] = [on.fake.addPlace('Cold cellar'), on.fake.addPlace('Attic')]
  await on.db.insert(pantryPlace).values([
    { id: CELLAR, order: 90, name: 'Cold cellar', grotti_place_id: cellar.id },
    { id: ATTIC, order: 91, name: 'Attic', grotti_place_id: attic.id },
  ])
  const salt_id = await on.given.thing('Salt', { grotti_thing_id: on.fake.addThing('Salt').id })
  await on.given.line(await on.given.sitting(burn, { label: 'Lunch' }), { pantry_item_id: salt_id })
  const shown = await shopping(burn, kim.cookie)
  const salt = shown.list?.items.find(({ pantry_item_id }) => pantry_item_id === salt_id)?.id ?? ''
  await ticking('PUT', burn, item, kim.cookie)
  await ticking('PUT', burn, salt, kim.cookie)

  return {
    burn,
    kim,
    list,
    cellar,
    attic,
    lanterns: { id, wanted: { item_id: item, place_id: CELLAR, amount: 3, unit: 'kg' } },
    salt: { id: salt_id, wanted: { item_id: salt, place_id: ATTIC, amount: 2, unit: 'kg' } },
  }
}

describe('the shopping list from Grotti', () => {
  it('has what the burn needs the first time somebody looks', async () => {
    const { shown, id } = await givenShopping()

    expect(shown).toMatchObject({
      buying_for: 4,
      list: { name: 'Food', gone: false, items: [{ name: 'Lanterns', pantry_item_id: id, ticked: null }] },
    })
  })

  it('shows how it was when Grotti does not answer', async () => {
    const { burn, kim } = await givenShopping()
    on.server.goesDown(true)

    expect(await shopping(burn, kim.cookie)).toMatchObject({
      list: { trouble: 'unreachable', read_at: START.toISOString(), items: [{ name: 'Lanterns' }] },
    })
  })

  it('says that the list is gone', async () => {
    const { burn, kim, list } = await givenShopping()
    on.fake.lists.splice(0, 1, { ...list, gone: true })

    expect((await shopping(burn, kim.cookie)).list).toMatchObject({
      gone: true,
      items: [{ name: 'Lanterns' }],
    })
  })

  it('is none without Grotti, and not there for a burn that has ended', async () => {
    const kim = await on.someone(['member'])
    const ended = await on.given.burn({ start_date: '2026-01-01', end_date: '2026-01-02' })
    const answer = await on.call({ method: 'GET', path: apiRoutes.getShoppingList.path(ended) }, kim.cookie)

    expect(await shopping(await on.given.burn(), kim.cookie)).toEqual({ list: null, buying_for: null })
    expect(answer.statusCode).toBe(404)
  })
})

describe('how many it is bought for', () => {
  it('is kept with and without Grotti', async () => {
    const kim = await on.someone(['member'])
    const burn = await on.given.burn()

    expect((await buying(burn, kim.cookie, 30)).json()).toEqual({ list: null, buying_for: 30 })
    expect(await shopping(burn, kim.cookie)).toEqual({ list: null, buying_for: 30 })
    expect((await buying(burn, kim.cookie, null)).json()).toEqual({ list: null, buying_for: null })
    expect((await buying(burn, kim.cookie, 0)).statusCode).toBe(400)
  })

  it('leaves the list where it is, and changes what is needed', async () => {
    const { burn, kim } = await givenShopping()

    expect((await buying(burn, kim.cookie, 9)).json()).toMatchObject({
      buying_for: 9,
      list: { name: 'Food' },
    })
    expect((await shopping(burn, kim.cookie)).list?.items[0]?.needed).toEqual([{ amount: 9, unit: 'kg' }])
  })

  it('is not there for a burn that has ended', async () => {
    const kim = await on.someone(['member'])
    const ended = await on.given.burn({ start_date: '2026-01-01', end_date: '2026-01-02' })

    expect((await buying(ended, kim.cookie, 3)).statusCode).toBe(404)
  })
})

describe('shopping', () => {
  it('ticks and unticks in the name of the member', async () => {
    const { burn, item, kim, list } = await givenShopping()
    const change = await stamp(list.id)

    expect((await ticking('PUT', burn, item, kim.cookie)).statusCode).toBe(204)
    expect(lastSent()).toEqual({
      path: `/api/lists/${list.id}/items/${item}/tick`,
      body: { acting_for: { id: kim.id, name: 'Kim' }, change },
    })
    on.server.goesDown(true)
    expect((await shopping(burn, kim.cookie)).list?.items[0]?.ticked?.by_name).toBe('Kim')

    on.server.goesDown(false)
    expect((await ticking('DELETE', burn, item, kim.cookie)).statusCode).toBe(204)
    expect((await shopping(burn, kim.cookie)).list?.items[0]?.ticked).toBeNull()
  })

  it('is told to Grotti as made on the list that the page showed', async () => {
    const { burn, item, kim, shown } = await givenShopping()
    const seen = shown.list?.seen ?? 0
    expect(seen).toBeGreaterThan(0)

    await ticking('PUT', burn, item, kim.cookie, seen - 1)
    expect(lastSent().body).toMatchObject({ change: { seen: seen - 1 } })

    const now = await stamp((await on.db.select().from(grottiList))[0]?.id ?? '')
    await ticking('DELETE', burn, item, kim.cookie, LATEST)
    expect(lastSent().body).toMatchObject({ change: { seen: now.seen } })
    expect((await ticking('PUT', burn, item, kim.cookie, -1)).statusCode).toBe(400)
  })

  it('calls somebody without a name Somebody', async () => {
    const { burn, item } = await givenShopping()
    const nameless = await on.someone(['member'], null)
    await ticking('PUT', burn, item, nameless.cookie)

    expect(lastSent().body).toMatchObject({ acting_for: { id: nameless.id, name: 'Somebody' } })
  })

  it('clears what is ticked', async () => {
    const { burn, item, kim } = await givenShopping()
    await ticking('PUT', burn, item, kim.cookie)

    expect((await clearing(burn, kim.cookie, [item])).statusCode).toBe(204)
    expect(on.fake.items[0]?.removed).not.toBeNull()
  })

  it('puts a thing in a room, and the pantry here knows at once', async () => {
    const { burn, id, item, kim, list } = await givenShopping()
    const place = on.fake.addPlace('Cold cellar')
    await on.db
      .insert(pantryPlace)
      .values({ id: CELLAR, order: 90, name: 'Cold cellar', grotti_place_id: place.id })
    await ticking('PUT', burn, item, kim.cookie)

    const change = await stamp(list.id)
    const put = await putting(burn, kim.cookie, { item_id: item, place_id: CELLAR, amount: 3, unit: 'kg' })
    expect(put.json()).toEqual({ gone: [] })
    expect(lastSent().body).toEqual({
      items: [{ item_id: item, place_id: place.id, amount: 3, unit: 'kg' }],
      acting_for: { id: kim.id, name: 'Kim' },
      change,
    })
    expect((await on.db.select().from(pantryItem).where(eq(pantryItem.id, id)))[0]).toMatchObject({
      stock_level: 'some',
      stock_amount: 3,
      counted_by_said: 'Kim',
    })
  })

  it('puts several away in one go, and the pantry here knows all of them at once', async () => {
    const { attic, burn, cellar, kim, lanterns, list, salt } = await givenCart()
    const change = await stamp(list.id)
    const before = deedsSent().length

    expect((await putting(burn, kim.cookie, lanterns.wanted, salt.wanted)).statusCode).toBe(200)

    expect(deedsSent()).toHaveLength(before + 1)
    expect(lastSent()).toEqual({
      path: `/api/lists/${list.id}/put-away`,
      body: {
        items: [
          { ...lanterns.wanted, place_id: cellar.id },
          { ...salt.wanted, place_id: attic.id },
        ],
        acting_for: { id: kim.id, name: 'Kim' },
        change,
      },
    })
    const counted = await on.db
      .select({ name: pantryItem.name, amount: pantryItem.stock_amount, by: pantryItem.counted_by_said })
      .from(pantryItem)
      .where(inArray(pantryItem.id, [lanterns.id, salt.id]))
      .orderBy(asc(pantryItem.name))
    expect(counted).toEqual([
      { name: 'Lanterns', amount: 3, by: 'Kim' },
      { name: 'Salt', amount: 2, by: 'Kim' },
    ])
  })

  it('leaves out and names what is no longer on the list, and puts the others away', async () => {
    const { attic, burn, kim, salt } = await givenCart()
    const gone = { ...salt.wanted, item_id: 'gone' }

    expect((await putting(burn, kim.cookie, gone, salt.wanted)).json()).toEqual({ gone: ['gone'] })
    expect(lastSent().body).toMatchObject({ items: [{ ...salt.wanted, place_id: attic.id }] })
  })

  it('says that all of it is gone to whoever puts the same cart away second', async () => {
    const { burn, kim, lanterns, salt } = await givenCart()
    const cart = [lanterns.wanted, salt.wanted]
    await putting(burn, kim.cookie, ...cart)
    const before = on.server.requests.length

    const second = await putting(burn, kim.cookie, ...cart)

    expect([second.statusCode, second.json()]).toEqual([200, { gone: cart.map(({ item_id }) => item_id) }])
    expect(on.server.requests).toHaveLength(before)
  })

  it('knows a thing by the id it had before it became one with another', async () => {
    const { burn, kim, salt } = await givenCart()
    on.fake.items.find(({ id }) => id === salt.wanted.item_id)?.also_ids.push('older')
    await ticking('PUT', burn, salt.wanted.item_id, kim.cookie)

    const put = await putting(burn, kim.cookie, { ...salt.wanted, item_id: 'older' })

    expect(put.json()).toEqual({ gone: [] })
    expect(on.fake.items.find(({ id }) => id === salt.wanted.item_id)?.removed).not.toBeNull()
  })

  it('says who put away what is still there because somebody else changed it', async () => {
    const { burn, kim, lanterns } = await givenCart()
    const bo = await on.someone(['member'], 'Bo')
    const { item_id } = lanterns.wanted
    const before = (await shopping(burn, kim.cookie)).list?.seen ?? 0
    await ticking('PUT', burn, item_id, bo.cookie)
    const shown = async () => (await shopping(burn, kim.cookie)).list?.items.find(({ id }) => id === item_id)
    expect(await shown()).not.toHaveProperty('put_away')

    const put = () =>
      on.call({ method: 'POST', path: apiRoutes.putShoppingAway.path(burn) }, kim.cookie, {
        items: [lanterns.wanted],
        seen: before,
      })
    on.later(60_000)
    await put()
    await put()

    expect(await shown()).toMatchObject({
      kept: true,
      put_away: { by_name: 'Kim', at: expect.any(String) },
      ticked: { by_name: 'Bo' },
    })
    expect(await stockOf(lanterns.id)).toBe(3)

    await ticking('DELETE', burn, item_id, bo.cookie)
    expect(await shown()).toMatchObject({ kept: true, put_away: { by_name: 'Kim' }, ticked: null })

    on.later(60_000)
    await ticking('PUT', burn, item_id, bo.cookie)
    expect(await shown()).toMatchObject({ kept: false, ticked: { by_name: 'Bo' } })
    expect(await shown()).not.toHaveProperty('put_away')

    await putting(burn, bo.cookie, { ...lanterns.wanted, amount: 2 })
    expect(await shown()).toBeUndefined()
    expect(await stockOf(lanterns.id)).toBe(5)
  })

  it('puts nothing away when one of several goes in a room nobody knows', async () => {
    const { burn, kim, lanterns, salt } = await givenCart()
    const before = on.server.requests.length

    const put = await putting(burn, kim.cookie, lanterns.wanted, { ...salt.wanted, place_id: NOWHERE })

    expect([put.statusCode, put.json()]).toEqual([412, { error: 'stale' }])
    expect(on.server.requests).toHaveLength(before)
  })

  it('knows only what was on the list when it was read', async () => {
    const { burn, item, kim } = await givenShopping()
    const gone = { item_id: 'gone', place_id: null, amount: null, unit: 'kg' }
    const before = on.server.requests.length

    expect((await ticking('PUT', burn, 'gone', kim.cookie)).statusCode).toBe(404)
    expect((await putting(burn, kim.cookie, gone)).json()).toEqual({ gone: ['gone'] })
    expect((await clearing(burn, kim.cookie, ['gone'])).statusCode).toBe(204)
    expect(on.server.requests).toHaveLength(before)

    await clearing(burn, kim.cookie, ['gone', item])
    expect(lastSent().body).toMatchObject({ item_ids: [item] })
  })

  it('takes a unit as long as those in Grotti', async () => {
    const { burn, item, kim } = await givenShopping()
    const body = { item_id: item, place_id: null, amount: 1 }

    expect((await putting(burn, kim.cookie, { ...body, unit: 'x'.repeat(40) })).statusCode).toBe(200)
    expect((await putting(burn, kim.cookie, { ...body, unit: 'x'.repeat(41) })).statusCode).toBe(400)
  })

  it('leaves out the amount and the room when there are none', async () => {
    const { burn, item, kim } = await givenShopping()
    await ticking('PUT', burn, item, kim.cookie)
    await putting(burn, kim.cookie, { item_id: item, place_id: null, amount: null, unit: 'kg' })

    expect(lastSent().body).toMatchObject({ items: [{ item_id: item }] })
  })

  it('knows no room that is not in Grotti', async () => {
    const { burn, item, kim } = await givenShopping()
    await on.db.insert(pantryPlace).values({ id: ATTIC, order: 91, name: 'Attic of old' })
    const body = { item_id: item, amount: null, unit: 'kg' }

    expect((await putting(burn, kim.cookie, { ...body, place_id: ATTIC })).statusCode).toBe(412)
    expect((await putting(burn, kim.cookie, { ...body, place_id: NOWHERE })).statusCode).toBe(412)
  })

  it('changes nothing when Grotti cannot be reached or has stopped', async () => {
    const { burn, item, kim } = await givenShopping()
    on.server.goesDown(true)
    const unreachable = await ticking('PUT', burn, item, kim.cookie)
    expect([unreachable.statusCode, unreachable.json().error]).toEqual([503, 'grotti_unreachable'])

    on.server.goesDown(false)
    on.server.end()
    const stopped = await ticking('PUT', burn, item, kim.cookie)
    expect([stopped.statusCode, stopped.json().error]).toEqual([503, 'grotti_stopped'])
    expect(on.fake.items[0]?.ticks).toEqual([])
  })

  it('only reaches what is on the list of this burn', async () => {
    const { burn, item, kim } = await givenShopping()
    const [other, without] = [await on.given.burn(), await on.given.burn()]
    await on.given.tied(other, on.fake.addList('Other').id)

    expect((await ticking('PUT', other, item, kim.cookie)).statusCode).toBe(404)
    expect((await ticking('PUT', without, item, kim.cookie)).statusCode).toBe(404)
    expect((await ticking('PUT', burn, item, kim.cookie)).statusCode).toBe(204)
  })
})

describe('needs that follow what is planned', () => {
  it('are sent a moment after something has changed here', async () => {
    const { burn, kim, list } = await givenShopping()
    await on.db.update(pantryItem).set({ need_more_at: null })
    const item = await on.given.thing('Candles', { grotti_thing_id: on.fake.addThing('Candles').id })

    await on.call({ method: 'PUT', path: apiRoutes.flagPantryNeedMore.path(item) }, kim.cookie)

    await vi.waitFor(
      () =>
        expect(on.fake.items.filter(({ list_id }) => list_id === list.id).map(({ name }) => name)).toContain(
          'Candles',
        ),
      5000,
    )
    expect((await shopping(burn, kim.cookie)).list?.items.at(-1)?.reasons).toMatchObject([
      { kind: 'added', by_name: 'Kim' },
    ])
  }, 10_000)
})

describe('who may shop', () => {
  it('is every approved member, and nobody else', async () => {
    const { burn, item } = await givenShopping()
    const [applicant, member, admin] = [
      await on.someone([]),
      await on.someone(['member']),
      await on.someone(['admin']),
    ]
    const put_away = { item_id: item, place_id: null, amount: null, unit: 'kg' }
    const tries = [
      (cookie = '') => on.call({ method: 'GET', path: apiRoutes.getShoppingList.path(burn) }, cookie),
      (cookie = '') => buying(burn, cookie, 4),
      (cookie = '') => ticking('DELETE', burn, item, cookie),
      (cookie = '') => ticking('PUT', burn, item, cookie),
      (cookie = '') => clearing(burn, cookie, ['another']),
      (cookie = '') => putting(burn, cookie, { ...put_away, item_id: 'another' }),
    ]

    for (const attempt of tries) {
      expect((await attempt()).statusCode).toBe(401)
      expect((await attempt(applicant.cookie)).statusCode).toBe(403)
      expect([200, 204, 400]).toContain((await attempt(member.cookie)).statusCode)
      expect([200, 204, 400]).toContain((await attempt(admin.cookie)).statusCode)
    }
  })
})
