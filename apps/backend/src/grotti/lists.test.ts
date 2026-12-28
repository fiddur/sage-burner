import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DbHandle } from '../db/index.ts'
import type { FakeGrotti } from './fake.testing.ts'

import { createDb, runMigrations } from '../db/index.ts'
import {
  account,
  event,
  eventShopping,
  grottiList,
  grottiSetting,
  mealIngredient,
  pantryItem,
  pantryPurchase,
} from '../db/schema.ts'
import { createGrottiApi } from './api.ts'
import { givens } from './burn.testing.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { keepLists, readList, shoppingListFor } from './lists.ts'
import { grottiSettingFor } from './setting.ts'

const NOW = new Date('2026-09-18T12:00:00.000Z')
const FLAGGED = '2026-09-18T11:00:00.000Z'

let handle: DbHandle
let fake: FakeGrotti

beforeEach(() => {
  handle = createDb({ url: ':memory:' })
  runMigrations(handle)
  fake = createFakeGrotti()
})

afterEach(() => handle.close())

const given = () => givens(handle.db)

const deps = () => ({ db: handle.db, now: () => NOW, api: createGrottiApi(fake.ask) })

const keep = () => keepLists(deps())

const read = (list_id: string) => readList(deps(), list_id)

const sent = (what: RegExp) =>
  fake.asked
    .filter(({ method, path }) => method !== 'GET' && what.test(path))
    .map(({ path, body }) => ({ path, body }))

const heldLists = () => handle.db.select().from(grottiList)

const itemsOn = (list_id: string) =>
  fake.items.filter((one) => one.list_id === list_id && one.removed === null).map(({ name }) => name)

const burnWith = async (list_id: string, over: Partial<typeof event.$inferInsert> = {}) => {
  const burn = await given().burn(over)
  await given().tied(burn, list_id, 2)

  return burn
}

const flag = async (id: string, by: string | null) => {
  await handle.db
    .update(pantryItem)
    .set({ need_more_by: by, need_more_at: FLAGGED })
    .where(eq(pantryItem.id, id))
}

const unflag = async (id: string) => {
  await handle.db
    .update(pantryItem)
    .set({ need_more_by: null, need_more_at: null })
    .where(eq(pantryItem.id, id))
}

const seenHigher = (list_id: string) =>
  handle.db.update(grottiList).set({ seen: 9000 }).where(eq(grottiList.id, list_id))

const flagOf = async (id: string) => {
  const [row] = await handle.db
    .select({
      by: pantryItem.need_more_by,
      at: pantryItem.need_more_at,
      list_id: pantryItem.need_more_list_id,
      item_id: pantryItem.need_more_item_id,
    })
    .from(pantryItem)
    .where(eq(pantryItem.id, id))

  return row
}

const NOTHING = { by: null, at: null, list_id: null, item_id: null }

const givenFlagged = async () => {
  const thing = fake.addThing('Coffee filters')
  const id = await given().thing('Coffee filters', { grotti_thing_id: thing.id })
  const by = await given().person('Elin')
  await flag(id, by)

  return { id, by, thing }
}

describe('sending what the burns need', () => {
  it('sends it once, and again when something has changed', async () => {
    const list = fake.addList('Food')
    const burn = await burnWith(list.id)
    const line = await given().line(await given().sitting(burn))

    expect(await keep()).toEqual([])
    await keep()
    expect(sent(/needs/u)).toHaveLength(1)
    expect(itemsOn(list.id)).toEqual(['Saffron'])

    await handle.db.update(mealIngredient).set({ amount: 7 }).where(eq(mealIngredient.id, line))
    await keep()
    expect(sent(/needs/u)).toHaveLength(2)
    expect(sent(/needs/u)[1]?.body).toMatchObject({ needs: [{ amount: 14 }] })
  })

  it('empties a list that no burn has any more, before it fills another', async () => {
    const [old, chosen] = [fake.addList('Old'), fake.addList('New')]
    const burn = await burnWith(old.id)
    await given().line(await given().sitting(burn))
    await keep()

    await given().tied(burn, chosen.id)
    await handle.db.update(eventShopping).set({ buying_for: 2 })
    await keep()

    expect(sent(/needs/u).map(({ path }) => path)).toEqual([
      `/api/lists/${old.id}/needs`,
      `/api/lists/${old.id}/needs`,
      `/api/lists/${chosen.id}/needs`,
    ])
    expect(itemsOn(old.id)).toEqual([])
    expect(itemsOn(chosen.id)).toEqual(['Saffron'])
    expect((await heldLists()).map(({ id }) => id)).toEqual([chosen.id])
  })

  it('keeps an untied list until Grotti has heard of it', async () => {
    const list = fake.addList('Food')
    await handle.db.insert(grottiList).values({ id: list.id, name: 'Food' })
    fake.breaks('unreachable')

    expect(await keep()).toEqual([{ ok: false, why: 'unreachable' }])
    expect(await heldLists()).toHaveLength(1)

    fake.breaks(undefined)
    expect(await keep()).toEqual([])
    expect(await heldLists()).toEqual([])
  })

  it('forgets an untied list that Grotti no longer has', async () => {
    await handle.db.insert(grottiList).values({ id: 'nowhere', name: 'Food' })
    await keep()

    expect(await heldLists()).toEqual([])
  })

  it('notes that a list is gone, goes on with the others, and does not ask again', async () => {
    const [gone, there] = [fake.addList('A'), fake.addList('B')]
    fake.lists.splice(0, 1, { ...gone, gone: true })
    await burnWith(gone.id)
    await given().line(await given().sitting(await burnWith(there.id)))

    expect(await keep()).toEqual([])
    await keep()

    expect((await heldLists()).map(({ id, gone_at }) => [id, gone_at])).toEqual([
      [gone.id, NOW.toISOString()],
      [there.id, null],
    ])
    expect(sent(/needs/u)).toHaveLength(2)
  })
})

describe('what somebody says there has to be more of', () => {
  it('goes on the list of the burn that ends first, by whoever said it', async () => {
    const [later, sooner] = [fake.addList('Later'), fake.addList('Sooner')]
    await burnWith(later.id, { end_date: '2026-12-01' })
    await burnWith(sooner.id)
    const { id, by, thing } = await givenFlagged()

    await keep()
    await keep()

    const added = sent(/items$/u)
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({
      path: `/api/lists/${sooner.id}/items`,
      body: {
        items: [{ name: 'Coffee filters', thing_id: thing.id }],
        acting_for: { id: by, name: 'Elin' },
        change: { made_at: FLAGGED },
      },
    })
    expect(await flagOf(id)).toMatchObject({ at: FLAGGED, list_id: sooner.id, item_id: fake.items[0]?.id })
  })

  it('is said by somebody who knows what was taken off the list before', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    await givenFlagged()
    const before = await deps().api.list(list.id)
    await keep()

    const seen = before.ok ? before.value.seen : 0
    expect(seen).toBeGreaterThan(0)
    expect(sent(/items$/u)[0]?.body).toMatchObject({ change: { seen } })
  })

  it('is by somebody who has left when the account is gone', async () => {
    await burnWith(fake.addList('Food').id)
    const { by } = await givenFlagged()
    await handle.db.delete(account).where(eq(account.id, by))
    await keep()

    expect(sent(/items$/u)[0]?.body).toMatchObject({
      acting_for: { id: 'left', name: 'Somebody who has left' },
    })
  })

  it('waits for a list when no burn has one', async () => {
    const { id } = await givenFlagged()
    await keep()

    expect(await flagOf(id)).toMatchObject({ at: FLAGGED, list_id: null, item_id: null })
  })

  it('is added once although the first answer never came', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    let lost = true
    const api = createGrottiApi(async (asking) => {
      const answer = await fake.ask(asking)
      if (!lost || !asking.path.endsWith('/items')) return answer
      lost = false

      return { ok: false, why: 'unreachable' }
    })

    expect(await keepLists({ ...deps(), api })).toEqual([{ ok: false, why: 'unreachable' }])
    await keep()
    await read(list.id)

    expect(fake.items[0]?.parts).toHaveLength(1)
    expect(await flagOf(id)).toMatchObject({ at: FLAGGED, list_id: list.id, item_id: fake.items[0]?.id })
  })

  it('comes off again when it is taken back before the lost answer was asked for again', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    const api = createGrottiApi(async (asking) => {
      const answer = await fake.ask(asking)

      return asking.path.endsWith('/items') ? { ok: false, why: 'unreachable' } : answer
    })

    await keepLists({ ...deps(), api })
    expect(itemsOn(list.id)).toEqual(['Coffee filters'])

    await unflag(id)
    await keep()

    expect(itemsOn(list.id)).toEqual([])
    expect(await flagOf(id)).toEqual(NOTHING)
  })

  it('comes off again when it is taken back', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    await keep()
    await unflag(id)
    await keep()

    expect(itemsOn(list.id)).toEqual([])
    expect(await flagOf(id)).toEqual(NOTHING)
  })

  it.each([
    [
      'somebody has it in the cart',
      () => (fake.items[0]?.ticks ?? []).push({ by: { name: 'Bo' }, at: FLAGGED }),
    ],
    ['somebody has written on it', () => (fake.items[0]?.comments ?? []).push({ text: 'The big ones' })],
    [
      'somebody else added it too',
      () =>
        (fake.items[0]?.parts ?? []).push({
          kind: 'added',
          by: { name: 'Bo' },
          label: null,
          amount: null,
          unit: null,
        }),
    ],
  ])('stays when it is taken back but %s', async (_why, happens) => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    await keep()
    happens()
    await unflag(id)
    await keep()

    expect(itemsOn(list.id)).toEqual(['Coffee filters'])
    expect(await flagOf(id)).toMatchObject({ at: null, list_id: list.id })
  })

  it('is not added twice when it is taken back and asked for again while a meal needs it too', async () => {
    const list = fake.addList('Food')
    const sitting = await given().sitting(await burnWith(list.id))
    const { id, by } = await givenFlagged()
    const line = await given().line(sitting, { pantry_item_id: id })
    await keep()
    const kinds = () => fake.items[0]?.parts.map(({ kind }) => kind).toSorted()

    await unflag(id)
    await keep()
    await flag(id, by)
    await keep()
    expect(kinds()).toEqual(['added', 'need'])

    await unflag(id)
    await handle.db.delete(mealIngredient).where(eq(mealIngredient.id, line))
    await keep()
    expect(itemsOn(list.id)).toEqual([])
    expect(await flagOf(id)).toEqual(NOTHING)
  })

  it.each([
    ['cleared', (item: FakeGrotti['items'][number]) => (item.removed = {})],
    [
      'in the cart',
      (item: FakeGrotti['items'][number]) => item.ticks.push({ by: { name: 'Bo' }, at: FLAGGED }),
    ],
  ])('does not go on to the next burn when it is %s', async (_how, happens) => {
    const [last, next] = [fake.addList('Last'), fake.addList('Next')]
    const burn = await burnWith(last.id)
    await burnWith(next.id, { end_date: '2026-12-01' })
    const { id } = await givenFlagged()
    await keep()
    for (const item of fake.items) happens(item)

    await handle.db.update(event).set({ end_date: '2026-09-17' }).where(eq(event.id, burn))
    await keep()

    expect(itemsOn(next.id)).toEqual([])
    expect(await flagOf(id)).toEqual(NOTHING)
  })

  it('is not added twice when Grotti was away, or the list was gone, for a while', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    await givenFlagged()
    await keep()

    fake.lists.splice(0, 1, { ...list, gone: true })
    await read(list.id)
    fake.lists.splice(0, 1, list)
    await keep()
    await read(list.id)
    await keep()

    expect(fake.items[0]?.parts).toHaveLength(1)
  })

  it('is no longer asked for when it was bought and cleared', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    await keep()
    await read(list.id)
    expect(await flagOf(id)).toMatchObject({ at: FLAGGED })

    for (const item of fake.items) item.removed = {}
    await read(list.id)

    expect(await flagOf(id)).toEqual(NOTHING)
  })

  it('is put on again when Grotti was put back to an older copy without it', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    await keep()
    await seenHigher(list.id)
    fake.items.splice(0)
    fake.forgetsChanges()
    await read(list.id)
    expect(await flagOf(id)).toMatchObject({ at: FLAGGED, list_id: null })

    await keep()

    expect(itemsOn(list.id)).toEqual(['Coffee filters'])
    expect(await flagOf(id)).toMatchObject({ at: FLAGGED, list_id: list.id })
  })

  it('is still asked for when it became one with another item', async () => {
    const list = fake.addList('Food')
    await burnWith(list.id)
    const { id } = await givenFlagged()
    await keep()
    const [item] = fake.items
    if (item === undefined) throw new Error('nothing was added')
    item.also_ids = [item.id]
    item.id = randomUUID()
    await read(list.id)

    expect(await flagOf(id)).toMatchObject({ at: FLAGGED })
  })

  it('moves with the burn to another list, and back again', async () => {
    const [first, second] = [fake.addList('First'), fake.addList('Second')]
    const burn = await burnWith(first.id)
    const { id } = await givenFlagged()
    await keep()

    await given().tied(burn, second.id)
    await keep()
    expect([itemsOn(first.id), itemsOn(second.id)]).toEqual([[], ['Coffee filters']])

    await given().tied(burn, first.id)
    await keep()
    await read(first.id)
    expect([itemsOn(first.id), itemsOn(second.id)]).toEqual([['Coffee filters'], []])
    expect(await flagOf(id)).toMatchObject({ at: FLAGGED, list_id: first.id })
  })

  it('goes on to the next burn when nobody bought it for the last one', async () => {
    const [last, next] = [fake.addList('Last'), fake.addList('Next')]
    const burn = await burnWith(last.id)
    await givenFlagged()
    await keep()
    await handle.db
      .update(event)
      .set({ start_date: '2026-09-01', end_date: '2026-09-02' })
      .where(eq(event.id, burn))
    await keep()
    expect(itemsOn(last.id)).toEqual(['Coffee filters'])

    await burnWith(next.id, { end_date: '2026-12-01' })
    await keep()
    expect([itemsOn(last.id), itemsOn(next.id)]).toEqual([[], ['Coffee filters']])
  })

  it('goes on another list when its own is gone', async () => {
    const [gone, there] = [fake.addList('Gone'), fake.addList('There')]
    await burnWith(gone.id)
    await burnWith(there.id, { end_date: '2026-12-01' })
    await givenFlagged()
    await keep()

    fake.lists.splice(0, 1, { ...gone, gone: true })
    await read(gone.id)
    await keep()

    expect(itemsOn(there.id)).toEqual(['Coffee filters'])
  })
})

describe('when Grotti refuses what is needed', () => {
  it('says so until it takes it', async () => {
    const list = fake.addList('Food')
    await given().line(await given().sitting(await burnWith(list.id)))
    const refusing = createGrottiApi(async (asking) =>
      asking.path.endsWith('/needs')
        ? { ok: false, why: 'refused', status: 400, code: 'bad_request' }
        : await fake.ask(asking),
    )

    await keepLists({ ...deps(), api: refusing })
    expect(await heldLists()).toMatchObject([{ refused: true, sent_hash: null }])

    await keep()
    expect(await heldLists()).toMatchObject([{ refused: false }])
  })
})

describe('reading a list', () => {
  it('saves what is on it, and forgets that it was gone', async () => {
    const list = fake.addList('Party food')
    await burnWith(list.id)
    await handle.db.update(grottiList).set({ gone_at: FLAGGED })

    expect(await read(list.id)).toEqual({ ok: true })
    expect(await heldLists()).toMatchObject([
      { name: 'Party food', items: [], read_at: NOW.toISOString(), gone_at: null },
    ])
  })

  it('keeps what it had when Grotti does not answer', async () => {
    const list = fake.addList('Food')
    await given().line(await given().sitting(await burnWith(list.id)))
    await keep()
    await read(list.id)
    const before = await heldLists()
    fake.breaks('unreachable')

    expect(await read(list.id)).toEqual({ ok: false, why: 'unreachable' })
    expect(await heldLists()).toEqual(before)
  })
})

describe('the shopping list of a burn', () => {
  const shown = async (burn: string) =>
    await shoppingListFor(handle.db, await grottiSettingFor(handle.db), burn)

  it('says why each thing is there, and which thing in the pantry it is', async () => {
    await given().connection()
    const list = fake.addList('Food')
    const burn = await burnWith(list.id)
    const { id } = await givenFlagged()
    const sitting = await given().sitting(burn)
    await given().line(sitting, { pantry_item_id: id, amount: 1 })
    await keep()
    const [item] = fake.items
    item?.ticks.push({ by: { name: 'Bo' }, at: FLAGGED }, { by: { name: 'Kim' }, at: NOW.toISOString() })
    await read(list.id)

    expect(await shown(burn)).toMatchObject({
      buying_for: 2,
      list: {
        name: 'Food',
        url: `https://grotti.example/lists/${list.id}`,
        read_at: NOW.toISOString(),
        trouble: null,
        gone: false,
        ticked_before: [],
        items: [
          {
            id: item?.id,
            name: 'Coffee filters',
            pantry_item_id: id,
            reasons: [
              { kind: 'need', label: 'Fri 18 Dinner: Dal', amount: 2, unit: 'kg', by_name: null },
              { kind: 'added', label: null, amount: null, by_name: 'Elin' },
            ],
            needed: [{ amount: 2, unit: 'kg' }],
            to_buy: [{ amount: 2, unit: 'kg' }],
            bought: [],
            enough: false,
            kept: false,
            ticked: { by_name: 'Bo', at: FLAGGED },
          },
        ],
      },
    })
  })

  it('names once what was ticked off before Grotti, for this burn only', async () => {
    await given().connection()
    const list = fake.addList('Food')
    const [burn, other] = [await burnWith(list.id), await burnWith(list.id)]
    const sitting = await given().sitting(burn)
    const id = await given().thing('Zucchini')
    await given().line(sitting, { name: 'Aniseed', bought_at: FLAGGED })
    await given().line(sitting, { name: 'aniseed ', bought_at: FLAGGED })
    await given().line(sitting, { name: 'Not bought' })
    await given().line(sitting, { pantry_item_id: id, bought_at: FLAGGED })
    await given().line(await given().sitting(other), { name: 'Elsewhere', bought_at: FLAGGED })
    await handle.db.insert(pantryPurchase).values({ event_id: burn, item_id: id, bought_at: FLAGGED })

    const before = async () => (await shown(burn)).list?.ticked_before.map((name) => name.toLowerCase())
    expect(await before()).toEqual(['aniseed', 'zucchini'])

    await deps().api.addItem(
      list.id,
      { id: 'by-hand', name: 'Aniseed' },
      { id: 'kim', name: 'Kim' },
      { id: 'added', made_at: FLAGGED, seen: 0 },
    )
    await read(list.id)
    expect(await before()).toEqual(['zucchini'])
  })

  it('is none without a list, and none until the pantry has been moved', async () => {
    const [without, burn] = [await given().burn(), await burnWith('list-1')]
    expect(await shown(burn)).toEqual({ list: null, buying_for: 2 })

    await given().connection({ moved_at: null })
    expect(await shown(burn)).toEqual({ list: null, buying_for: 2 })

    await handle.db.delete(grottiSetting)
    await given().connection()
    expect((await shown(burn)).list?.name).toBe('Food')
    expect(await shown(without)).toEqual({ list: null, buying_for: null })
  })
})
