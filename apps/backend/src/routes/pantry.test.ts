import type { PantryItem, PantryListResponse, PantryPlacesResponse } from '@sage-burner/shared'

import { apiRoutes, MAX_PANTRY_NOTE } from '@sage-burner/shared'
import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { WithGrotti } from './grotti.testing.ts'

import {
  account,
  grottiSetting,
  mealIngredient,
  pantryHeart,
  pantryItem,
  pantryItemAllergy,
  pantryItemPlace,
  pantryPlace,
} from '../db/schema.ts'
import { buildWithGrotti, START } from './grotti.testing.ts'

const NOW = START.toISOString()
const LACTOSE = 'a11e0000-0000-4000-8000-000000000004'
const GLUTEN = 'a11e0000-0000-4000-8000-000000000002'

let on: WithGrotti

beforeEach(async () => {
  on = await buildWithGrotti()
})

afterEach(async () => {
  await on.close()
})

const connected = () => on.given.connection({ ...on.server.issue(), seen: 0 })

const listed = async (cookie: string) =>
  (await on.call({ method: 'GET', path: apiRoutes.getPantry.path() }, cookie)).json<PantryListResponse>()

const itemsOf = async (cookie: string) => (await listed(cookie)).items

const oneItem = async (cookie: string, id: string): Promise<PantryItem> => {
  const found = (await itemsOf(cookie)).find((item) => item.id === id)
  if (found === undefined) throw new Error('no such thing')

  return found
}

const add = (cookie: string | undefined, payload: object) =>
  on.call({ method: 'POST', path: apiRoutes.addPantryItem.path() }, cookie, payload)

const edit = (cookie: string | undefined, id: string, payload: object) =>
  on.call({ method: 'PATCH', path: apiRoutes.updatePantryItem.path(id) }, cookie, payload)

const withdraw = (cookie: string | undefined, id: string) =>
  on.call({ method: 'DELETE', path: apiRoutes.withdrawPantryItem.path(id) }, cookie)

const restore = (cookie: string | undefined, id: string) =>
  on.call({ method: 'POST', path: apiRoutes.restorePantryItem.path(id) }, cookie)

const count = (cookie: string | undefined, id: string, payload: object) =>
  on.call({ method: 'PUT', path: apiRoutes.setPantryStock.path(id) }, cookie, payload)

const flag = (cookie: string | undefined, id: string) =>
  on.call({ method: 'PUT', path: apiRoutes.flagPantryNeedMore.path(id) }, cookie)

const unflag = (cookie: string | undefined, id: string) =>
  on.call({ method: 'DELETE', path: apiRoutes.unflagPantryNeedMore.path(id) }, cookie)

const putSpot = (cookie: string | undefined, id: string, place_id: string, payload: object) =>
  on.call({ method: 'PUT', path: apiRoutes.putPantrySpot.path(id, place_id) }, cookie, payload)

const removeSpot = (cookie: string | undefined, id: string, place_id: string) =>
  on.call({ method: 'DELETE', path: apiRoutes.removePantrySpot.path(id, place_id) }, cookie)

const added = async (cookie: string, name: string, over: object = {}): Promise<PantryItem> =>
  (await add(cookie, { kind: 'staple', name, ...over })).json().item

const givenRoom = async (cookie: string, name: string): Promise<string> => {
  on.fake.addPlace(name)
  const read = await on.call({ method: 'GET', path: apiRoutes.getPantryPlaces.path() }, cookie)
  const found = read.json<PantryPlacesResponse>().places.find((place) => place.name === name)
  if (found === undefined) throw new Error(`no ${name}`)

  return found.id
}

const givenRice = async () => {
  await connected()
  const ada = await on.someone(['admin', 'member'], 'Ada')
  const rice = await added(ada.cookie, 'Rice')

  return { ada, rice }
}

describe('the pantry a member reads', () => {
  it('starts out empty, with no rooms', async () => {
    const ada = await on.someone(['member'], 'Ada')

    expect(await itemsOf(ada.cookie)).toEqual([])
    expect(
      (await on.call({ method: 'GET', path: apiRoutes.getPantryPlaces.path() }, ada.cookie)).json(),
    ).toEqual({ places: [] })
  })

  it('is ordered by name whatever the capitals', async () => {
    const { ada } = await givenRice()
    await added(ada.cookie, 'aubergine')
    await added(ada.cookie, 'Basil')

    expect((await itemsOf(ada.cookie)).map(({ name }) => name)).toEqual(['aubergine', 'Basil', 'Rice'])
  })

  it('carries the rows somebody took off, since the page tells the two apart', async () => {
    const { ada, rice } = await givenRice()
    await withdraw(ada.cookie, rice.id)

    expect((await oneItem(ada.cookie, rice.id)).withdrawn_at).toBe(NOW)
  })

  it.each([
    ['things', apiRoutes.getPantry.path()],
    ['rooms', apiRoutes.getPantryPlaces.path()],
  ])('keeps its %s from somebody signed out, and from an account with no role yet', async (_what, path) => {
    const newcomer = await on.someone([], 'Nils')

    expect((await on.call({ method: 'GET', path })).statusCode).toBe(401)
    expect((await on.call({ method: 'GET', path }, newcomer.cookie)).statusCode).toBe(403)
  })
})

describe('counting a thing, which any member may do', () => {
  it('takes a count from a member who is no admin', async () => {
    const { rice } = await givenRice()
    const bo = await on.someone(['member'], 'Bo')

    const written = await count(bo.cookie, rice.id, { amount: null, level: 'plenty' })

    expect(written.statusCode).toBe(200)
    expect(written.json().item).toMatchObject({ stock_level: 'plenty', counted_by_name: 'Bo' })
  })

  it('refuses an amount beside a level that is not some', async () => {
    const { ada, rice } = await givenRice()

    expect((await count(ada.cookie, rice.id, { amount: 2, level: 'plenty' })).statusCode).toBe(400)
    expect((await count(ada.cookie, rice.id, { amount: 2, level: 'some' })).statusCode).toBe(200)
  })

  it('is refused to somebody signed out', async () => {
    const { rice } = await givenRice()

    expect((await count(undefined, rice.id, { amount: null, level: 'out' })).statusCode).toBe(401)
  })
})

describe('asking for more of something, which any member may do', () => {
  const asOf = async (cookie: string, id: string) => (await oneItem(cookie, id)).need_more

  it('stamps who asked and when', async () => {
    const { ada, rice } = await givenRice()

    expect((await flag(ada.cookie, rice.id)).statusCode).toBe(204)
    expect(await asOf(ada.cookie, rice.id)).toEqual({ by: ada.id, by_name: 'Ada', at: NOW })
  })

  it('keeps the first asker when somebody else presses it again', async () => {
    const { ada, rice } = await givenRice()
    const bo = await on.someone(['member'], 'Bo')
    await flag(ada.cookie, rice.id)

    expect((await flag(bo.cookie, rice.id)).statusCode).toBe(204)
    expect((await asOf(ada.cookie, rice.id))?.by_name).toBe('Ada')
  })

  it('leaves the count alone, because the shelf and the request are two questions', async () => {
    const { ada, rice } = await givenRice()
    await count(ada.cookie, rice.id, { amount: null, level: 'plenty' })

    await flag(ada.cookie, rice.id)

    expect((await oneItem(ada.cookie, rice.id)).stock_level).toBe('plenty')
  })

  it('takes it back, and says so however often it is asked', async () => {
    const { ada, rice } = await givenRice()
    await flag(ada.cookie, rice.id)

    expect((await unflag(ada.cookie, rice.id)).statusCode).toBe(204)
    expect((await unflag(ada.cookie, rice.id)).statusCode).toBe(204)
    expect(await asOf(ada.cookie, rice.id)).toBeNull()
  })

  it('refuses a thing somebody took off the list, and one that was never on it', async () => {
    const { ada, rice } = await givenRice()
    await withdraw(ada.cookie, rice.id)

    expect((await flag(ada.cookie, rice.id)).statusCode).toBe(404)
    expect((await flag(ada.cookie, randomUUID())).statusCode).toBe(404)
  })

  it('is refused to somebody signed out, both ways round', async () => {
    const { rice } = await givenRice()

    expect((await flag(undefined, rice.id)).statusCode).toBe(401)
    expect((await unflag(undefined, rice.id)).statusCode).toBe(401)
  })

  it('goes on saying more is needed once whoever asked has left', async () => {
    const { ada, rice } = await givenRice()
    const bo = await on.someone(['member'], 'Bo')
    await flag(bo.cookie, rice.id)

    await on.db.delete(account).where(eq(account.id, bo.id))

    expect(await asOf(ada.cookie, rice.id)).toEqual({ by: null, by_name: null, at: NOW })
  })
})

describe('what is on the list, which is the admin’s', () => {
  it('adds one, defaulting the unit, putting it in no room and trimming the note', async () => {
    await connected()
    const ada = await on.someone(['admin'], 'Ada')

    const made = await add(ada.cookie, { kind: 'spice', name: 'Cumin' })

    expect(made.statusCode).toBe(201)
    expect(made.json().item).toMatchObject({ unit: 'pcs', places: [], note: '', created_at: NOW })
    expect((await added(ada.cookie, 'Beans', { note: '  Dry weight  ' })).note).toBe('Dry weight')
  })

  it('refuses a member', async () => {
    const { rice } = await givenRice()
    const bo = await on.someone(['member'], 'Bo')

    expect((await add(bo.cookie, { kind: 'spice', name: 'Cumin' })).statusCode).toBe(403)
    expect((await edit(bo.cookie, rice.id, { name: 'Ris' })).statusCode).toBe(403)
    expect((await withdraw(bo.cookie, rice.id)).statusCode).toBe(403)
    expect((await restore(bo.cookie, rice.id)).statusCode).toBe(403)
  })

  it('will not have the same thing twice, whatever the capitals, also when it is taken off', async () => {
    const { ada, rice } = await givenRice()

    const again = await add(ada.cookie, { kind: 'staple', name: '  rice ' })
    expect(again.statusCode).toBe(409)
    expect(again.json().error).toBe('conflict')

    await withdraw(ada.cookie, rice.id)
    expect((await add(ada.cookie, { kind: 'staple', name: 'RICE' })).statusCode).toBe(409)
  })

  it('refuses a rename onto a name that is taken, also by one that is taken off', async () => {
    const { ada, rice } = await givenRice()
    const dill = await added(ada.cookie, 'Dill')
    await withdraw(ada.cookie, dill.id)

    expect((await edit(ada.cookie, rice.id, { name: 'dill' })).statusCode).toBe(409)
    expect((await edit(ada.cookie, rice.id, { name: 'Dill seeds' })).statusCode).toBe(200)
  })

  it('refuses a note longer than the bound the form is held to', async () => {
    const { ada, rice } = await givenRice()
    const [longest, too_long] = ['x'.repeat(MAX_PANTRY_NOTE), 'x'.repeat(MAX_PANTRY_NOTE + 1)]

    expect((await add(ada.cookie, { kind: 'staple', name: 'Beans', note: too_long })).statusCode).toBe(400)
    expect((await add(ada.cookie, { kind: 'staple', name: 'Beans', note: longest })).statusCode).toBe(201)
    expect((await edit(ada.cookie, rice.id, { note: too_long })).statusCode).toBe(400)
    expect((await edit(ada.cookie, rice.id, { note: longest })).statusCode).toBe(200)
  })

  it('turns what the sittings need into a new unit, and keeps the old one where it cannot', async () => {
    const { ada, rice } = await givenRice()
    await edit(ada.cookie, rice.id, { unit: 'kg' })
    const sitting = await on.given.sitting(await on.given.burn())
    const line = await on.given.line(sitting, { pantry_item_id: rice.id, amount: 1.2 })
    const lineNow = async () => {
      const [found] = await on.db.select().from(mealIngredient).where(eq(mealIngredient.id, line))

      return { amount: found?.amount, unit: found?.unit }
    }

    await count(ada.cookie, rice.id, { level: 'some', amount: 2 })

    expect((await edit(ada.cookie, rice.id, { unit: 'g' })).json().item).toMatchObject({ stock_amount: 2000 })
    expect(await lineNow()).toEqual({ amount: 1200, unit: null })

    await edit(ada.cookie, rice.id, { unit: 'pkt' })
    expect(await lineNow()).toEqual({ amount: 1200, unit: 'g' })

    await edit(ada.cookie, rice.id, { kind: 'spice' })
    expect(await lineNow()).toEqual({ amount: 1200, unit: 'g' })

    await edit(ada.cookie, rice.id, { unit: 'kg' })
    expect(await lineNow()).toEqual({ amount: 1.2, unit: null })
  })

  it('does so too when it is added by the name of one that is new from Grotti', async () => {
    const { ada } = await givenRice()
    const oats = on.fake.addThing('Oats')
    oats.other_names.push('Oatmeal')
    const id = await on.given.thing('Oats', { unit: 'kg', unchecked: true, grotti_thing_id: oats.id })
    const sitting = await on.given.sitting(await on.given.burn())
    await on.given.line(sitting, { pantry_item_id: id, amount: 0.5 })

    expect((await add(ada.cookie, { kind: 'breakfast', name: 'Oatmeal', unit: 'g' })).statusCode).toBe(201)

    expect(await oneItem(ada.cookie, id)).toMatchObject({ kind: 'breakfast', unit: 'g', unchecked: false })

    expect(await on.db.select().from(mealIngredient)).toMatchObject([
      { pantry_item_id: id, amount: 500, unit: null },
    ])
  })

  it('refuses a patch that asks for nothing', async () => {
    const { ada, rice } = await givenRice()

    expect((await edit(ada.cookie, rice.id, {})).statusCode).toBe(400)
  })

  it('takes one off softly, and says so again when it is already off', async () => {
    const { ada, rice } = await givenRice()

    expect((await withdraw(ada.cookie, rice.id)).statusCode).toBe(204)
    expect((await withdraw(ada.cookie, rice.id)).statusCode).toBe(204)
  })

  it('has nothing to change, take off or put back that is not there', async () => {
    const { ada } = await givenRice()

    expect((await edit(ada.cookie, randomUUID(), { name: 'Cumin' })).statusCode).toBe(404)
    expect((await withdraw(ada.cookie, randomUUID())).statusCode).toBe(404)
    expect((await restore(ada.cookie, randomUUID())).statusCode).toBe(404)
  })
})

describe('putting a thing in a room, which any member may do', () => {
  const givenHouse = async () => {
    const { ada, rice } = await givenRice()
    const bo = await on.someone(['member'], 'Bo')
    const kitchen = await givenRoom(ada.cookie, 'Kitchen')
    const cellar = await givenRoom(ada.cookie, 'Cellar')

    return { ada, bo, rice, kitchen, cellar }
  }

  it('reads back in the order of the rooms, whatever order they were written in', async () => {
    const { bo, rice, kitchen, cellar } = await givenHouse()

    await putSpot(bo.cookie, rice.id, cellar, { spot: 'R2' })
    const written = await putSpot(bo.cookie, rice.id, kitchen, { spot: '' })

    expect(written.statusCode).toBe(200)
    expect(written.json().item.places).toEqual([
      { place_id: kitchen, name: 'Kitchen', spot: '' },
      { place_id: cellar, name: 'Cellar', spot: 'R2' },
    ])
  })

  it('takes a thing out of one room and leaves the others, and says 204 either way', async () => {
    const { bo, rice, kitchen, cellar } = await givenHouse()
    await putSpot(bo.cookie, rice.id, cellar, { spot: 'R2' })
    await putSpot(bo.cookie, rice.id, kitchen, { spot: 'shelf' })

    expect((await removeSpot(bo.cookie, rice.id, cellar)).statusCode).toBe(204)
    expect((await removeSpot(bo.cookie, rice.id, cellar)).statusCode).toBe(204)
    expect(await oneItem(bo.cookie, rice.id)).toMatchObject({
      withdrawn_at: null,
      places: [{ place_id: kitchen, name: 'Kitchen', spot: 'shelf' }],
    })
  })

  it('is a 404 for a room nobody named, and for a thing that is not there or is taken off', async () => {
    const { ada, bo, rice, cellar } = await givenHouse()

    expect((await putSpot(bo.cookie, rice.id, randomUUID(), { spot: 'R2' })).statusCode).toBe(404)
    expect((await putSpot(bo.cookie, randomUUID(), cellar, { spot: 'R2' })).statusCode).toBe(404)

    await withdraw(ada.cookie, rice.id)
    expect((await putSpot(bo.cookie, rice.id, cellar, { spot: 'R2' })).statusCode).toBe(404)
  })

  it('is no business of somebody signed out, or of an account with no role yet', async () => {
    const { rice, cellar } = await givenHouse()
    const newcomer = await on.someone([], 'Nils')

    expect((await putSpot(undefined, rice.id, cellar, { spot: 'R2' })).statusCode).toBe(401)
    expect((await removeSpot(undefined, rice.id, cellar)).statusCode).toBe(401)
    expect((await putSpot(newcomer.cookie, rice.id, cellar, { spot: 'R2' })).statusCode).toBe(403)
    expect((await removeSpot(newcomer.cookie, rice.id, cellar)).statusCode).toBe(403)
  })

  it('stays where it is when the edit says nothing about rooms', async () => {
    const { ada, rice, cellar } = await givenHouse()
    await putSpot(ada.cookie, rice.id, cellar, { spot: 'R2' })

    const written = await edit(ada.cookie, rice.id, { unit: 'kg' })

    expect(written.json().item.places).toEqual([{ place_id: cellar, name: 'Cellar', spot: 'R2' }])
  })

  it('refuses a room nobody named on the form rather than dropping it quietly', async () => {
    const { ada, rice } = await givenHouse()
    const places = [{ place_id: randomUUID(), spot: 'R2' }]

    expect((await add(ada.cookie, { kind: 'staple', name: 'Oats', places })).statusCode).toBe(400)
    expect((await edit(ada.cookie, rice.id, { places })).statusCode).toBe(400)
    expect((await itemsOf(ada.cookie)).map(({ name }) => name)).toEqual(['Rice'])
  })
})

describe('writing to the pantry without a working connection', () => {
  const givenStored = async () => {
    const kim = await on.someone(['admin', 'member'], 'Kim')
    const [cellar, attic] = [randomUUID(), randomUUID()]
    await on.db.insert(pantryPlace).values([
      { id: cellar, order: 0, name: 'Cellar' },
      { id: attic, order: 1, name: 'Attic' },
    ])
    const [rice, gone] = [await on.given.thing('Rice'), await on.given.thing('Gone', { withdrawn_at: NOW })]
    await on.db.insert(pantryItemPlace).values({ item_id: rice, place_id: cellar, spot: 'R2' })

    return { kim, rice, gone, cellar, attic }
  }

  type Stored = Awaited<ReturnType<typeof givenStored>>

  const stored = async () => ({
    items: await on.db.select().from(pantryItem),
    rooms: await on.db.select().from(pantryPlace),
    spots: await on.db.select().from(pantryItemPlace),
    tags: await on.db.select().from(pantryItemAllergy),
  })

  const states = [
    ['nobody has connected Grotti', async () => undefined],
    ['the pantry is not moved yet', () => on.given.connection({ ...on.server.issue(), moved_at: null })],
  ] as const

  const writes: [string, number, (at: Stored) => ReturnType<typeof count>][] = [
    ['counting', 200, ({ kim, rice }) => count(kim.cookie, rice, { level: 'out', amount: null })],
    ['the spot', 200, ({ kim, rice, attic }) => putSpot(kim.cookie, rice, attic, { spot: 'R3' })],
    ['taking it out of a room', 204, ({ kim, rice, cellar }) => removeSpot(kim.cookie, rice, cellar)],
    ['adding', 201, ({ kim }) => add(kim.cookie, { kind: 'spice', name: 'Saffron' })],
    [
      'changing',
      200,
      ({ kim, rice }) => edit(kim.cookie, rice, { kind: 'spice', allergy_item_ids: [GLUTEN] }),
    ],
    ['taking off', 204, ({ kim, rice }) => withdraw(kim.cookie, rice)],
    ['putting back', 200, ({ kim, gone }) => restore(kim.cookie, gone)],
    ['Need more', 204, ({ kim, rice }) => flag(kim.cookie, rice)],
  ]

  describe.each(states)('when %s', (_state, given) => {
    it.each(writes)('refuses %s and changes nothing', async (_what, _status, write) => {
      const at = await givenStored()
      await given()
      const before = await stored()

      const answer = await write(at)

      expect(answer.statusCode).toBe(503)
      expect(answer.json().error).toBe('grotti_stopped')
      expect(await stored()).toEqual(before)
      expect(on.server.requests).toEqual([])
    })
  })

  const givenMoved = async () => {
    const at = await givenStored()
    await on.given.connection(on.server.issue())
    const [cellar, attic] = [on.fake.addPlace('Cellar'), on.fake.addPlace('Attic')]
    const rice = on.fake.addThing('Rice')
    for (const [id, grotti_place_id] of [
      [at.cellar, cellar.id],
      [at.attic, attic.id],
    ] as const) {
      await on.db.update(pantryPlace).set({ grotti_place_id }).where(eq(pantryPlace.id, id))
    }
    on.fake.count(rice, { place_id: cellar.id, level: 'plenty' })
    await on.db.update(pantryItem).set({ grotti_thing_id: rice.id }).where(eq(pantryItem.id, at.rice))

    return at
  }

  it.each(writes)('takes %s with a connection', async (_what, status, write) => {
    const at = await givenMoved()
    const before = await stored()

    expect((await write(at)).statusCode).toBe(status)
    expect(await stored()).not.toEqual(before)
  })

  const failures = [
    [
      'has ended',
      'grotti_stopped',
      () => on.db.update(grottiSetting).set({ access_token: 'ended', refresh_token: 'ended' }),
      () => on.db.update(grottiSetting).set({ ...on.server.issue(), trouble: null }),
    ],
    [
      'is cut off',
      'grotti_unreachable',
      async () => on.server.goesDown(true),
      async () => on.server.goesDown(false),
    ],
  ] as const

  describe.each(failures)('when the connection %s', (_how, error, fails, recovers) => {
    const kept_here = ['changing', 'Need more']

    it.each(writes.filter(([what]) => !kept_here.includes(what)))(
      'refuses %s and changes nothing',
      async (_what, _status, write) => {
        const at = await givenMoved()
        await fails()
        const before = await stored()
        const answer = await write(at)

        expect(answer.statusCode).toBe(503)
        expect(answer.json().error).toBe(error)
        expect(await stored()).toEqual(before)
      },
    )

    it('takes what only this app keeps of a thing, but not its name or note', async () => {
      const { kim, rice } = await givenMoved()
      await fails()
      const own = { kind: 'spice', unit: 'kg', allergy_item_ids: [GLUTEN] }

      expect((await edit(kim.cookie, rice, own)).json().item).toMatchObject({
        kind: 'spice',
        unit: 'kg',
        allergies: [{ id: GLUTEN }],
      })
      expect((await edit(kim.cookie, rice, { name: 'Risotto rice' })).statusCode).toBe(503)
      expect((await edit(kim.cookie, rice, { note: 'Short' })).statusCode).toBe(503)
      expect(await oneItem(kim.cookie, rice)).toMatchObject({ name: 'Rice', note: '' })
    })

    it('takes Need more, and puts it on the list when it works again', async () => {
      const { kim, rice } = await givenMoved()
      const food = on.fake.addList('Food')
      await on.given.tied(await on.given.burn(), food.id)
      await fails()

      expect((await flag(kim.cookie, rice)).statusCode).toBe(204)
      await on.app.grotti.tick()
      expect(on.fake.items).toEqual([])

      await recovers()
      await on.app.grotti.tick()
      expect(on.fake.items).toMatchObject([{ list_id: food.id, name: 'Rice' }])
    })
  })

  it('says what is wrong with the question before it says that nobody has connected Grotti', async () => {
    const { kim, rice, cellar } = await givenStored()
    const nowhere = randomUUID()

    expect((await count(kim.cookie, rice, { level: 'lots' })).statusCode).toBe(400)
    expect((await count(kim.cookie, nowhere, { level: 'out', amount: null })).statusCode).toBe(404)
    expect((await putSpot(kim.cookie, rice, cellar, {})).statusCode).toBe(400)
    expect((await putSpot(kim.cookie, nowhere, cellar, { spot: '' })).statusCode).toBe(404)
    expect((await add(kim.cookie, { name: '' })).statusCode).toBe(400)
    expect((await add(kim.cookie, { kind: 'spice', name: 'rice' })).statusCode).toBe(409)
    expect((await edit(kim.cookie, rice, {})).statusCode).toBe(400)
    expect((await edit(kim.cookie, nowhere, { name: 'Oats' })).statusCode).toBe(404)
    expect((await withdraw(kim.cookie, nowhere)).statusCode).toBe(404)
    expect((await restore(kim.cookie, nowhere)).statusCode).toBe(404)
    expect((await flag(kim.cookie, nowhere)).statusCode).toBe(404)
  })

  it('takes back that more is needed', async () => {
    const { kim } = await givenStored()
    const salt = await on.given.thing('Salt', { need_more_at: NOW, need_more_by: kim.id })

    expect((await unflag(kim.cookie, salt)).statusCode).toBe(204)
    expect((await oneItem(kim.cookie, salt)).need_more).toBeNull()
  })

  it('takes hearts, and what a sitting needs', async () => {
    const { kim, rice } = await givenStored()
    const burn = await on.given.burn()
    await on.given.stay(burn, { account_id: kim.id })
    const sitting = await on.given.sitting(burn)

    const hearted = await on.call(
      { method: 'PUT', path: apiRoutes.heartPantryItem.path(burn, rice) },
      kim.cookie,
    )
    const needed = await on.call(
      { method: 'POST', path: apiRoutes.addMealIngredient.path(sitting) },
      kim.cookie,
      { pantry_item_id: rice, amount: 2 },
    )

    expect(hearted.statusCode).toBe(204)
    expect(await on.db.select().from(pantryHeart)).toMatchObject([{ item_id: rice }])
    expect(needed.statusCode).toBe(201)
    expect(needed.json().meal.ingredients).toMatchObject([{ pantry_item_id: rice, name: 'Rice', amount: 2 }])
  })
})

describe('what a pantry thing is tagged as containing', () => {
  const [gluten, lactose] = [
    { id: GLUTEN, label: 'Gluten (non-celiac)' },
    { id: LACTOSE, label: 'Lactose' },
  ]

  const givenTagged = async (...allergy_item_ids: string[]) => {
    await connected()
    const ada = await on.someone(['admin', 'member'], 'Ada')
    const { id } = await added(ada.cookie, 'Cashew', { allergy_item_ids })

    return { ada, id, tags: async () => (await oneItem(ada.cookie, id)).allergies }
  }

  it('comes back on the list, named, in the order the vocabulary is in', async () => {
    const { ada, tags } = await givenTagged(LACTOSE, GLUTEN)

    expect(await tags()).toEqual([gluten, lactose])
    expect((await added(ada.cookie, 'Rice')).allergies).toEqual([])
  })

  it('replaces the whole set rather than adding to it, and clears it when it is empty', async () => {
    const { ada, id, tags } = await givenTagged(LACTOSE, GLUTEN)

    await edit(ada.cookie, id, { allergy_item_ids: [GLUTEN] })
    expect(await tags()).toEqual([gluten])

    await edit(ada.cookie, id, { allergy_item_ids: [] })
    expect(await tags()).toEqual([])
  })

  it('leaves the tags alone when the patch says nothing about them', async () => {
    const { ada, id, tags } = await givenTagged(LACTOSE)

    expect((await edit(ada.cookie, id, { note: 'Unsalted' })).statusCode).toBe(200)

    expect(await tags()).toEqual([lactose])
  })

  it('refuses an allergy item nobody has heard of, and writes nothing', async () => {
    const { ada, id, tags } = await givenTagged(LACTOSE)

    const changed = await edit(ada.cookie, id, { allergy_item_ids: [GLUTEN, randomUUID()] })
    const made = await add(ada.cookie, { kind: 'staple', name: 'Almond', allergy_item_ids: [randomUUID()] })

    expect([changed.statusCode, made.statusCode]).toEqual([400, 400])
    expect(await tags()).toEqual([lactose])
    expect((await itemsOf(ada.cookie)).map(({ name }) => name)).toEqual(['Cashew'])
  })

  it('keeps the tags through being taken off the list and put back', async () => {
    const { ada, id, tags } = await givenTagged(LACTOSE)

    await withdraw(ada.cookie, id)
    expect(await tags()).toEqual([lactose])

    expect((await restore(ada.cookie, id)).json().item.allergies).toEqual([lactose])
  })

  it('loses a tag whose allergy item an admin retires, rather than refusing the retirement', async () => {
    const { ada, tags } = await givenTagged(LACTOSE, GLUTEN)

    const gone = await on.call(
      { method: 'DELETE', path: apiRoutes.deleteAllergyItem.path(LACTOSE) },
      ada.cookie,
    )

    expect(gone.statusCode).toBe(204)
    expect(await tags()).toEqual([gluten])
  })

  it('is no business of a member to write', async () => {
    const { id, tags } = await givenTagged()
    const bo = await on.someone(['member'], 'Bo')

    expect((await edit(bo.cookie, id, { allergy_item_ids: [LACTOSE] })).statusCode).toBe(403)
    expect(await tags()).toEqual([])
  })
})

describe('what the tag table itself refuses, which no route has to be trusted for', () => {
  const tag = (item_id: string, allergy_item_id: string) => () =>
    on.client
      .prepare('INSERT INTO pantry_item_allergy (item_id, allergy_item_id) VALUES (?, ?)')
      .run(item_id, allergy_item_id)

  const tagsLeft = () => on.client.prepare('SELECT * FROM pantry_item_allergy').all().length

  it('takes a tag, and refuses the same one twice', async () => {
    const cashew = await on.given.thing('Cashew')

    expect(tag(cashew, LACTOSE)).not.toThrow()
    expect(tag(cashew, LACTOSE)).toThrow()
  })

  it('refuses a tag on a thing that is not there, or of an allergy item that is not', async () => {
    const cashew = await on.given.thing('Cashew')

    expect(tag(randomUUID(), LACTOSE)).toThrow()
    expect(tag(cashew, randomUUID())).toThrow()
  })

  it('takes its tags with it when the pantry row is deleted outright', async () => {
    const cashew = await on.given.thing('Cashew')
    tag(cashew, LACTOSE)()
    expect(tagsLeft()).toBe(1)

    on.client.prepare('DELETE FROM pantry_item WHERE id = ?').run(cashew)

    expect(tagsLeft()).toBe(0)
  })
})

describe('what the room tables themselves refuse, which no route has to be trusted for', () => {
  const room = (name: string) => () => {
    const id = randomUUID()
    on.client.prepare('INSERT INTO pantry_place (id, "order", name) VALUES (?, ?, ?)').run(id, 0, name)

    return id
  }

  const put =
    (item_id: string, place_id: string, spot = '') =>
    () =>
      on.client
        .prepare('INSERT INTO pantry_item_place (item_id, place_id, spot) VALUES (?, ?, ?)')
        .run(item_id, place_id, spot)

  const drop = (place_id: string) => () =>
    on.client.prepare('DELETE FROM pantry_place WHERE id = ?').run(place_id)

  it('takes a thing in a room, and refuses the same room twice', async () => {
    const [rice, cellar] = [await on.given.thing('Rice'), room('Cellar')()]

    expect(put(rice, cellar, 'R2')).not.toThrow()
    expect(put(rice, cellar, 'R3')).toThrow()
  })

  it('refuses a spot in a room nobody named, or for a thing that is not there', async () => {
    const [rice, cellar] = [await on.given.thing('Rice'), room('Cellar')()]

    expect(put(rice, randomUUID())).toThrow()
    expect(put(randomUUID(), cellar)).toThrow()
  })

  it('refuses to drop a room that still holds something', async () => {
    const [rice, cellar, hallway] = [await on.given.thing('Rice'), room('Cellar')(), room('Hallway')()]
    put(rice, cellar, 'R2')()

    expect(drop(cellar)).toThrow()
    expect(drop(hallway)).not.toThrow()
  })

  it('takes a thing’s spots with it when the pantry row is deleted outright', async () => {
    const [rice, cellar] = [await on.given.thing('Rice'), room('Cellar')()]
    put(rice, cellar, 'R2')()

    on.client.prepare('DELETE FROM pantry_item WHERE id = ?').run(rice)

    expect(on.client.prepare('SELECT * FROM pantry_item_place').all()).toEqual([])
  })

  it('refuses a room with no name, and a second one of the same name whatever the capitals', () => {
    expect(room('Cellar')).not.toThrow()
    expect(room('  ')).toThrow()
    expect(room(' cellar ')).toThrow()
  })
})

describe('what the table itself refuses, which no route has to be trusted for', () => {
  const insert = (values: Record<string, null | number | string>) => {
    const columns = Object.keys(values)
    const statement = on.client.prepare(
      `INSERT INTO pantry_item (${columns.map((column) => `"${column}"`).join(', ')}) ` +
        `VALUES (${columns.map(() => '?').join(', ')})`,
    )

    return () => statement.run(...Object.values(values))
  }

  const row = (over: Record<string, null | number | string> = {}) => ({
    id: randomUUID(),
    kind: 'staple',
    name: `Rice ${randomUUID()}`,
    unit: 'kg',
    created_at: NOW,
    ...over,
  })

  it('takes an ordinary row', () => {
    expect(insert(row())).not.toThrow()
  })

  it('refuses a kind nobody named', () => {
    expect(insert(row({ kind: 'pudding' }))).toThrow()
  })

  it('refuses a name that is only spaces', () => {
    expect(insert(row({ name: '   ' }))).toThrow()
  })

  it('refuses an empty unit', () => {
    expect(insert(row({ unit: '' }))).toThrow()
  })

  it('takes a request nobody signed, which is what is left when the account goes', () => {
    expect(insert(row({ need_more_at: NOW }))).not.toThrow()
  })

  it('refuses a stock level nobody named', () => {
    expect(insert(row({ stock_level: 'lots' }))).toThrow()
  })

  it('takes a count of some with an amount, and refuses that amount anywhere else', () => {
    expect(insert(row({ stock_amount: 2, stock_level: 'some' }))).not.toThrow()
    expect(insert(row({ stock_amount: 2, stock_level: 'plenty' }))).toThrow()
    expect(insert(row({ stock_amount: 2, stock_level: null }))).toThrow()
  })

  it('refuses an amount below nothing', () => {
    expect(insert(row({ stock_amount: -1, stock_level: 'some' }))).toThrow()
  })

  it('refuses the same name twice, withdrawn or not', () => {
    expect(insert(row({ name: 'Pepper' }))).not.toThrow()
    expect(insert(row({ name: ' pepper ' }))).toThrow()
    expect(insert(row({ name: 'PEPPER', withdrawn_at: NOW }))).toThrow()
  })
})
