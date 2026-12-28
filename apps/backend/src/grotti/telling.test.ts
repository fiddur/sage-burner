import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DbHandle } from '../db/index.ts'
import type { Told } from '../push/notify.ts'

import { createDb, runMigrations } from '../db/index.ts'
import { grottiList, grottiSetting } from '../db/schema.ts'
import { createGrottiApi } from './api.ts'
import { givens } from './burn.testing.ts'
import { saveConnection, tieList } from './connecting.ts'
import { createFakeGrotti } from './fake.testing.ts'
import { GROTTI_ADDRESS } from './http.testing.ts'
import { readList } from './lists.ts'
import { grottiSettingFor } from './setting.ts'
import { tellOfTrouble } from './telling.ts'

const NOW = new Date('2026-09-18T12:00:00.000Z')

let handle: DbHandle
let told: string[] = []

beforeEach(() => {
  handle = createDb({ url: ':memory:' })
  runMigrations(handle)
  told = []
})

afterEach(() => handle.close())

const given = () => givens(handle.db)

const now = () => NOW

const tick = () =>
  tellOfTrouble({
    db: handle.db,
    now,
    tell: async ({ body }) => {
      told.push(body)
    },
  })

const stops = () => handle.db.update(grottiSetting).set({ trouble: 'stopped' })

const heldUp = () => new Promise<void>(() => undefined)

const goes = () => handle.db.update(grottiList).set({ gone_at: NOW.toISOString() })

const connectAgain = async () =>
  saveConnection(handle.db, NOW, await grottiSettingFor(handle.db), {
    address: GROTTI_ADDRESS,
    client_id: 'app_1',
    tokens: { access_token: 'access-2', refresh_token: 'refresh-2', expires_at: '2036-01-01T00:00:00.000Z' },
    account_id: await given().person('Salt'),
    households: [{ id: 'house', name: 'The house' }],
  })

describe('a connection that has stopped', () => {
  it('is told once, with where to connect it again', async () => {
    await given().connection({ trouble: 'stopped' })
    const tell = vi.fn<(one: Told) => Promise<void>>(async () => undefined)

    for (const _ of [1, 2, 3]) await tellOfTrouble({ db: handle.db, now, tell })

    expect(tell.mock.calls).toEqual([
      [
        {
          category: 'grotti_trouble',
          body: 'Sage Burner is no longer let in by Grotti, so the pantry and the shopping lists here are not kept up to date. Connect it again under ⚙️ → Grotti.',
          link: '/admin/grotti',
        },
      ],
    ])
    expect((await grottiSettingFor(handle.db))?.trouble_told_at).toBe(NOW.toISOString())
  })

  it('is told again when it stops after being connected again', async () => {
    await given().connection({ trouble: 'stopped' })
    await tick()
    await connectAgain()
    await tick()
    expect(told).toHaveLength(1)

    await stops()
    await tick()
    expect(told).toHaveLength(2)
  })

  it.each([null, 'unreachable'] as const)('is not one whose trouble is %s', async (trouble) => {
    await given().connection({ trouble })
    await tick()
    expect(told).toEqual([])

    await stops()
    await tick()
    expect(told).toHaveLength(1)
  })
})

describe('a list that is gone', () => {
  it('is told once, by its name and the burns ahead that use it', async () => {
    await given().tied(await given().burn({ name: 'Winter burn', end_date: '2026-12-01' }), 'food')
    await given().tied(await given().burn({ name: 'Autumn burn' }), 'food')
    await given().tied(await given().burn({ name: 'Spring burn', end_date: '2026-09-17' }), 'food')
    await tick()
    expect(told).toEqual([])

    await goes()
    await tick()
    await tick()
    expect(told).toEqual([
      'The shopping list Food for Autumn burn, Winter burn is gone in Grotti, or no longer shared with Sage Burner. Choose another under ⚙️ → Grotti.',
    ])
  })

  it('is told of for a burn that ends today, but not for one that has ended or for none', async () => {
    await given().tied(await given().burn({ name: 'Today', end_date: '2026-09-18' }), 'today')
    await given().tied(await given().burn({ name: 'Yesterday', end_date: '2026-09-17' }), 'yesterday')
    await handle.db.insert(grottiList).values({ id: 'untied', name: 'Untied' })
    await goes()
    await tick()

    expect(told).toEqual([expect.stringContaining('for Today is gone')])
  })

  it('is told of although what was told before it is still held up', async () => {
    await given().connection({ trouble: 'stopped' })
    await given().tied(await given().burn(), 'food')
    await given().tied(await given().burn({ name: 'Winter burn' }), 'drinks')
    await goes()
    const tell = vi.fn<(one: Told) => Promise<void>>(heldUp)
    void tellOfTrouble({ db: handle.db, now, tell })

    await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(3))
  })

  it('is not told again when it is still gone after connecting again', async () => {
    await given().connection({ trouble: 'stopped' })
    await given().tied(await given().burn(), 'food')
    await goes()
    await tick()
    expect(told).toHaveLength(2)

    await connectAgain()
    await goes()
    await tick()
    expect(told).toHaveLength(2)
  })

  it('is told again when it has been back and goes again', async () => {
    const fake = createFakeGrotti()
    const { id } = fake.addList('Food')
    const burn = await given().burn()
    await given().connection()
    await given().tied(burn, id)

    const waysBack = [
      () => readList({ db: handle.db, now, api: createGrottiApi(fake.ask) }, id),
      () => tieList(handle.db, burn, { id, name: 'Food' }),
    ]
    for (const [at, comesBack] of waysBack.entries()) {
      await goes()
      await tick()
      expect(told).toHaveLength(at + 1)
      await comesBack()
    }

    await goes()
    await tick()
    expect(told).toHaveLength(waysBack.length + 1)
  })
})
