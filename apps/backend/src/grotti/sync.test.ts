import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Kitchen } from './kitchen.testing.ts'

import { grottiList } from '../db/schema.ts'
import { createGrottiApi } from './api.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { NOW, openKitchen } from './kitchen.testing.ts'
import { syncPantry } from './sync.ts'

let kitchen: Kitchen
let fake: ReturnType<typeof createFakeGrotti>

beforeEach(() => {
  kitchen = openKitchen()
  fake = createFakeGrotti()
})

afterEach(() => kitchen.handle.close())

const sync = (ask = fake.ask) =>
  syncPantry(kitchen.work({ api: createGrottiApi(ask), household_id: 'house' }))

const askedFor = () => fake.asked.splice(0).map(({ path }) => path)

const PANTRY = '/api/households/house/pantry'

describe('reading what has changed in Grotti', () => {
  it('reads everything the first time, and only what is new after that', async () => {
    kitchen.connect({ moved_at: NOW })
    fake.addPlace('Cellar')
    const rice = fake.addThing('Rice')

    expect(await sync()).toEqual({ ok: true })
    expect(askedFor()).toEqual([PANTRY])
    expect(kitchen.setting()).toMatchObject({ seen: 2, read_at: NOW })

    rice.name = 'Ris'
    fake.touched(rice)
    await sync()

    expect(askedFor()).toEqual(['/api/changes?after=2'])
    expect(kitchen.items().map(({ name }) => name)).toEqual(['Ris'])
    expect(kitchen.setting().seen).toBe(3)
  })

  it('goes on until there is no more', async () => {
    kitchen.connect({ moved_at: NOW, seen: 1 })
    const pages = [
      { changes: [], seen: 2, more: true, start_over: false },
      { changes: [], seen: 5, more: false, start_over: false },
    ]
    const asked: string[] = []

    await sync(async ({ path }) => {
      asked.push(path)

      return { ok: true, value: pages.shift() }
    })

    expect(asked).toEqual(['/api/changes?after=1', '/api/changes?after=2'])
    expect(kitchen.setting().seen).toBe(5)
  })

  it('reads everything rather than asking for the same page for ever', async () => {
    kitchen.connect({ moved_at: NOW, seen: 1 })
    const asked: string[] = []

    await sync(async (asking) => {
      asked.push(asking.path)
      if (asked.length > 5) throw new Error('asked for ever')

      return asking.path === PANTRY
        ? await fake.ask(asking)
        : { ok: true, value: { changes: [], seen: 1, more: true, start_over: false } }
    })

    expect(asked).toEqual(['/api/changes?after=1', PANTRY])
  })

  it('reads everything again when the household has changed, such as a new room', async () => {
    kitchen.connect({ moved_at: NOW })
    fake.addThing('Rice')
    await sync()
    askedFor()

    fake.addPlace('Cellar')
    await sync()

    expect(askedFor()).toEqual(['/api/changes?after=1', PANTRY])
    expect(kitchen.rooms().map(({ name }) => name)).toEqual(['Cellar'])
  })

  it('leaves out a thing and a household that are not ours', async () => {
    kitchen.connect({ moved_at: NOW, seen: 1 })
    const thing = structuredClone(fake.addThing('Theirs'))
    const other = { household_id: 'other' }

    await sync(async () => ({
      ok: true,
      value: {
        changes: [
          { kind: 'thing', ...other, thing: { ...thing, ...other } },
          { kind: 'household', ...other, thing: null },
        ],
        seen: 9,
        more: false,
        start_over: false,
      },
    }))

    expect(kitchen.items()).toHaveLength(0)
    expect(kitchen.setting().seen).toBe(9)
  })

  it('starts over when Grotti says so', async () => {
    kitchen.connect({ moved_at: NOW })
    fake.addThing('Rice')
    await sync()
    askedFor()

    fake.startsOver()
    await sync()

    expect(askedFor()).toEqual(['/api/changes?after=1', PANTRY])
  })

  it.each([
    ['while it is connected', 500],
    ['before it was connected again', 0],
  ])('removes nothing when Grotti was put back to an older copy %s, and moves again', async (_when, seen) => {
    kitchen.connect({ moved_at: NOW, seen, highest_seen: 500 })
    const cellar = kitchen.room('Cellar', { grotti_place_id: 'place-gone' })
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-gone', grotti_seq: 490 })
    kitchen.put(rice.id, cellar.id, 'R2')

    const told = await sync(async (asking) =>
      asking.path.startsWith('/api/changes')
        ? { ok: true, value: { changes: [], seen: 2, more: false, start_over: true } }
        : await fake.ask(asking),
    )

    expect(told).toEqual({ ok: true, has_to_move_again: true })
    expect(kitchen.itemNow(rice.id)).toMatchObject({ withdrawn_at: null, grotti_seq: 0 })
    expect(kitchen.placesOf(rice.id)).toEqual([{ name: 'Cellar', spot: 'R2' }])
    expect(kitchen.setting()).toMatchObject({ seen: 0, highest_seen: 0, moved_at: null })
  })
})

describe('when Grotti was put back to an older copy, and has had more changes than before since', () => {
  const restored = { ok: true, has_to_move_again: true }

  it('notices a thing that is older than it was', async () => {
    fake.addPlace('Cellar')
    const thing = fake.addThing('Rice')
    fake.addThing('Oats')
    kitchen.connect({ moved_at: NOW, highest_seen: 3 })
    const rice = kitchen.item('Rice', { grotti_thing_id: thing.id, grotti_seq: thing.seq + 1 })

    expect(await sync()).toEqual(restored)
    expect(kitchen.itemNow(rice.id)).toMatchObject({ withdrawn_at: null, grotti_seq: 0 })
  })

  it('notices a thing that Grotti has never heard of', async () => {
    fake.addThing('Oats')
    fake.addThing('Salt')
    kitchen.connect({ moved_at: NOW, highest_seen: 2 })
    const rice = kitchen.item('Rice', { grotti_thing_id: 'thing-later', grotti_seq: 2 })

    expect(await sync()).toEqual(restored)
    expect(kitchen.itemNow(rice.id)).toMatchObject({ withdrawn_at: null })
  })

  it('does not take a thing that was removed for one it has never heard of', async () => {
    const thing = fake.addThing('Rice')
    const rice = kitchen.item('Rice', { grotti_thing_id: thing.id, grotti_seq: thing.seq })
    await createGrottiApi(fake.ask).removeThing(thing.id, { id: 'elin', name: 'Elin' })
    kitchen.connect({ moved_at: NOW, highest_seen: 1 })

    expect(await sync()).toEqual({ ok: true })
    expect(kitchen.itemNow(rice.id).withdrawn_at).not.toBeNull()
  })

  it('does not take what was counted while it read for something older', async () => {
    const thing = fake.addThing('Rice')
    kitchen.connect({ moved_at: NOW, highest_seen: 1 })
    kitchen.item('Rice', { grotti_thing_id: thing.id, grotti_seq: thing.seq + 40 })

    expect(await sync()).toEqual({ ok: true })
  })

  it('sends the shopping and what somebody needs more of again', async () => {
    fake.addThing('Oats')
    kitchen.connect({ moved_at: NOW, highest_seen: 500 })
    const salt = kitchen.item('Salt', {
      need_more_at: NOW,
      need_more_list_id: 'list-1',
      need_more_item_id: 'item-1',
    })
    kitchen.handle.db.insert(grottiList).values({ id: 'list-1', name: 'Food', sent_hash: 'sent' }).run()

    await sync()

    expect(kitchen.itemNow(salt.id)).toMatchObject({
      need_more_at: NOW,
      need_more_list_id: null,
      need_more_item_id: 'item-1',
    })
    expect(kitchen.handle.db.select().from(grottiList).get()?.sent_hash).toBeNull()
  })
})

describe('when Grotti does not answer', () => {
  it('leaves everything as it was when it cannot be reached', async () => {
    kitchen.connect({ moved_at: NOW, seen: 1 })
    kitchen.item('Rice', { grotti_thing_id: 'thing-1' })
    const before = [kitchen.items(), kitchen.setting()]
    fake.breaks('unreachable')

    expect(await sync()).toEqual({ ok: false, why: 'unreachable' })

    expect([kitchen.items(), kitchen.setting()]).toEqual(before)
  })

  it('has stopped when the person no longer sees the household, and the copy stays', async () => {
    kitchen.connect({ moved_at: NOW, seen: 1 })
    kitchen.item('Rice', { grotti_thing_id: 'thing-1' })

    const answer = await sync(async ({ path }) =>
      path === PANTRY
        ? { ok: false, why: 'refused', status: 404, code: 'not_found' }
        : {
            ok: true,
            value: {
              changes: [{ kind: 'household_gone', household_id: 'house', thing: null }],
              seen: 4,
              more: false,
              start_over: false,
            },
          },
    )

    expect(answer.ok).toBe(false)
    expect(kitchen.setting()).toMatchObject({ trouble: 'stopped', seen: 1 })
    expect(kitchen.items()).toMatchObject([{ name: 'Rice', withdrawn_at: null }])
  })

  it('has not stopped for another refusal', async () => {
    kitchen.connect({ moved_at: NOW })

    await sync(async () => ({ ok: false, why: 'refused', status: 429, code: 'too_many' }))

    expect(kitchen.setting().trouble).toBeNull()
  })
})

describe('when the connection was replaced while an answer was on its way', () => {
  it('uses nothing of the answer', async () => {
    kitchen.connect({ moved_at: NOW })
    fake.addThing('Rice')

    await sync(async (asking) => {
      kitchen.handle.client.exec("UPDATE grotti_setting SET household_id = 'other'")

      return await fake.ask(asking)
    })

    expect(kitchen.items()).toHaveLength(0)
    expect(kitchen.setting()).toMatchObject({ seen: 0, read_at: null })
  })

  it('asks nothing when it already was', async () => {
    kitchen.connect({ moved_at: NOW, household_id: 'other' })

    expect(await sync()).toEqual({ ok: true })
    expect(fake.asked).toEqual([])
  })
})
