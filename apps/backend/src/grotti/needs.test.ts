import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DbHandle } from '../db/index.ts'

import { createDb, runMigrations } from '../db/index.ts'
import { meal, mealIngredient, pantryItem, pantryPurchase } from '../db/schema.ts'
import { givens } from './burn.testing.ts'
import { mealSaid, needsFor } from './needs.ts'

const TODAY = '2026-09-18'
const LIST = 'list-1'
const BOUGHT = '2026-09-10T00:00:00.000Z'

let handle: DbHandle

beforeEach(() => {
  handle = createDb({ url: ':memory:' })
  runMigrations(handle)
})

afterEach(() => handle.close())

const given = () => givens(handle.db)

const needs = (today = TODAY) => needsFor(handle.db, today, LIST)

const amounts = async () => (await needs()).map(({ amount }) => amount)

describe('what the meals of a burn need', () => {
  it('names the thing in Grotti and what it is for', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 10)
    const sitting = await given().sitting(burn, { serves: 4 })
    const rice = await given().thing('Rice', { grotti_thing_id: 'thing-1' })
    const line = await given().line(sitting, { pantry_item_id: rice, amount: 2 })

    expect(await needs()).toEqual([
      {
        key: `meal/${sitting}/${line}`,
        name: 'Rice',
        thing_id: 'thing-1',
        amount: 5,
        unit: 'kg',
        label: 'Fri 18 Dinner: Dal',
      },
    ])
  })

  it('takes what was only written as it is written', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 3)
    await given().line(await given().sitting(burn, { food_idea: ' ' }))

    expect(await needs()).toMatchObject([{ name: 'Saffron', amount: 3, unit: 'g', label: 'Fri 18 Dinner' }])
    expect((await needs())[0]).not.toHaveProperty('thing_id')
  })

  it('does not ask for a thing that was ticked for that burn before Grotti, unless it was added since', async () => {
    const [burn, other] = [await given().burn(), await given().burn()]
    for (const one of [burn, other]) await given().tied(one, LIST, 1)
    const rice = await given().thing('Rice')
    await handle.db.insert(pantryPurchase).values({ event_id: burn, item_id: rice, bought_at: BOUGHT })
    const sitting = await given().sitting(burn)
    await given().line(sitting, { pantry_item_id: rice, amount: 1 })
    await given().line(sitting, { pantry_item_id: rice, amount: 2, created_at: '2026-09-11T00:00:00.000Z' })
    await given().line(await given().sitting(other), { pantry_item_id: rice, amount: 4 })

    expect((await amounts()).toSorted()).toEqual([2, 4])
  })

  it('never sends more than Grotti takes, of one thing or in all', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 1000)
    const sitting = await given().sitting(burn)
    await given().line(sitting, { amount: 5000 })
    expect(await amounts()).toEqual([1_000_000])

    for (let at = 0; at < 2000; at += 1) await given().line(sitting)
    expect(await needs()).toHaveLength(2000)
  })

  it('counts those who are here that day and have a place', async () => {
    const burn = await given().burn({ member_cap: 3 })
    await given().tied(burn, LIST)
    await given().stay(burn, { payment_status: 'paid', joined_at: '2026-02-01' })
    await given().stay(burn, { payment_status: 'paid', arrival_date: '2026-09-19' })
    await given().stay(burn, { payment_status: 'paid', departure_date: '2026-09-18' })
    await given().stay(burn, { payment_status: 'unpaid' })
    await given().line(await given().sitting(burn))
    await given().line(await given().sitting(burn, { date: '2026-09-19' }))
    await given().line(await given().sitting(burn, { date: '2026-09-20' }))

    expect(await amounts()).toEqual([2, 2, 2])

    await given().stay(burn, {
      payment_status: 'paid',
      departure_date: '2026-09-18',
      joined_at: '2025-01-01',
    })

    expect(await amounts()).toEqual([2, 1, 1])
  })

  it('buys for as many as somebody has said instead', async () => {
    const burn = await given().burn()
    await given().stay(burn)
    await given().line(await given().sitting(burn))
    await given().tied(burn, LIST, 30)
    expect(await amounts()).toEqual([30])

    await given().tied(burn, LIST, null)
    expect(await amounts()).toEqual([1])
  })

  it('leaves out a line that comes to nothing, and keeps one without an amount', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST)
    const sitting = await given().sitting(burn)
    await given().line(sitting, { amount: 4 })
    const line = await given().line(sitting, { amount: null, name: 'Bay leaves' })

    expect(await needs()).toEqual([
      { key: `meal/${sitting}/${line}`, name: 'Bay leaves', label: 'Fri 18 Dinner: Dal' },
    ])
  })

  it('rounds to three decimals', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 1)
    await given().line(await given().sitting(burn, { serves: 3 }))

    expect(await amounts()).toEqual([0.333])
  })

  it('asks for a very little of what is needed in less than that', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 10)
    await given().line(await given().sitting(burn, { serves: 40 }), { amount: 0.001 })

    expect(await amounts()).toEqual([0.001])
  })

  it('leaves out a meal that has been, and keeps the one today', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 1)
    await given().line(await given().sitting(burn, { date: '2026-09-17' }), { name: 'Yesterday' })
    await given().line(await given().sitting(burn), { name: 'Today' })

    expect((await needs()).map(({ name }) => name)).toEqual(['Today'])
  })

  it('leaves out what was ticked off before', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 1)
    const sitting = await given().sitting(burn)
    await given().line(sitting, { name: 'Bought', bought_at: BOUGHT })
    await given().line(sitting, { name: 'Not yet' })

    expect((await needs()).map(({ name }) => name)).toEqual(['Not yet'])
  })

  it('still needs a thing that was taken off the pantry', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 1)
    const rice = await given().thing('Rice', { withdrawn_at: BOUGHT })
    await given().line(await given().sitting(burn), { pantry_item_id: rice })

    expect(await needs()).toMatchObject([{ name: 'Rice' }])
  })

  it('keeps the key when the meal moves, and changes the amount with the servings', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 12)
    const sitting = await given().sitting(burn, { serves: 4 })
    await given().line(sitting)
    const [before] = await needs()

    await handle.db.update(meal).set({ date: '2026-09-19', serves: 6 }).where(eq(meal.id, sitting))
    const [after] = await needs()

    expect(after?.key).toBe(before?.key)
    expect([before?.amount, after?.amount]).toEqual([3, 2])
    expect(after?.label).toBe('Sat 19 Dinner: Dal')
  })
})

describe('what people have a heart for', () => {
  it('says at which burn it is wanted when two of them share a list', async () => {
    const coffee = await given().thing('Coffee')
    for (const name of ['Autumn burn', 'Winter burn']) {
      const burn = await given().burn({ name })
      await given().tied(burn, LIST)
      await given().heart(await given().stay(burn), coffee)
    }

    expect((await needs()).map(({ label }) => label).toSorted()).toEqual([
      'Autumn burn: 1 wants it',
      'Winter burn: 1 wants it',
    ])
  })

  it('says how many want it, and never who', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST)
    const coffee = await given().thing('Coffee', { grotti_thing_id: 'thing-2' })
    await given().heart(await given().stay(burn), coffee)
    await given().heart(await given().stay(burn), coffee)

    expect(await needs()).toEqual([
      { key: `burn/${burn}/heart/${coffee}`, name: 'Coffee', thing_id: 'thing-2', label: '2 want it' },
    ])
  })

  it('leaves out what was bought for this burn, but not what was bought for another', async () => {
    const [burn, other] = [await given().burn(), await given().burn({ end_date: '2026-12-01' })]
    await given().tied(burn, LIST)
    const [coffee, tea] = [await given().thing('Coffee'), await given().thing('Festival tea')]
    const stay = await given().stay(burn)
    await given().heart(stay, coffee)
    await given().heart(stay, tea)
    await handle.db.insert(pantryPurchase).values([
      { event_id: burn, item_id: coffee, bought_at: BOUGHT },
      { event_id: other, item_id: tea, bought_at: BOUGHT },
    ])

    expect((await needs()).map(({ name }) => name)).toEqual(['Festival tea'])
  })

  it('leaves out a thing that was taken off the pantry', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST)
    const coffee = await given().thing('Coffee')
    await given().heart(await given().stay(burn), coffee)
    expect(await needs()).toHaveLength(1)

    await handle.db.update(pantryItem).set({ withdrawn_at: BOUGHT })
    expect(await needs()).toEqual([])
  })
})

describe('which burns a list is for', () => {
  it('takes every burn on the list and none on another, the soonest first', async () => {
    const [later, sooner, elsewhere] = [
      await given().burn({ end_date: '2026-10-20' }),
      await given().burn(),
      await given().burn(),
    ]
    await given().tied(later, LIST, 1)
    await given().tied(sooner, LIST, 1)
    await given().tied(elsewhere, 'list-2', 1)
    await given().line(await given().sitting(later), { name: 'Later' })
    await given().line(await given().sitting(sooner), { name: 'Sooner' })
    await given().line(await given().sitting(elsewhere), { name: 'Elsewhere' })

    expect((await needs()).map(({ name }) => name)).toEqual(['Sooner', 'Later'])
  })

  it('needs nothing for a burn that has ended', async () => {
    const burn = await given().burn({ start_date: '2026-09-10', end_date: '2026-09-17' })
    await given().tied(burn, LIST, 1)
    await given().line(await given().sitting(burn))
    await given().heart(await given().stay(burn), await given().thing('Coffee'))

    expect(await needs()).toEqual([])
    expect(await needs('2026-09-17')).toHaveLength(2)
  })

  it('says the same thing twice in the same way', async () => {
    const burn = await given().burn()
    await given().tied(burn, LIST, 1)
    const sitting = await given().sitting(burn)
    for (const name of ['Rice', 'Dal', 'Oil']) await given().line(sitting, { name })
    const first = JSON.stringify(await needs())

    await handle.db.update(mealIngredient).set({ amount: 1 })

    expect(JSON.stringify(await needs())).toBe(first)
  })
})

describe('what a meal is called', () => {
  it('fits in what Grotti takes, on one line', () => {
    const said = mealSaid({ date: TODAY, label: 'Dinner', food_idea: `Dal\nand ${'rice '.repeat(80)}` })

    expect(said.length).toBeLessThanOrEqual(200)
    expect(said.startsWith('Fri 18 Dinner: Dal and rice')).toBe(true)
  })
})
