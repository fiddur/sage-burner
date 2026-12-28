import type {
  GrottiResponse,
  NotificationsResponse,
  PantryListResponse,
  ShoppingListResponse,
} from '@sage-burner/shared'

import { apiRoutes } from '@sage-burner/shared'
import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WithGrotti } from './grotti.testing.ts'

import {
  eventShopping,
  grottiList,
  grottiSetting,
  grottiState,
  pantryItem,
  pantryItemPlace,
  pantryPlace,
} from '../db/schema.ts'
import { GROTTI_STATE_TTL_SECONDS } from '../grotti/connecting.ts'
import { statementForACopy } from '../grotti/copy.testing.ts'
import { createFakeGrotti } from '../grotti/fake.testing.ts'
import { createFakeGrottiHttp, GROTTI_ADDRESS } from '../grotti/http.testing.ts'
import { grottiSettingFor } from '../grotti/setting.ts'
import { buildWithGrotti, START } from './grotti.testing.ts'

let on: WithGrotti

beforeEach(async () => {
  on = await buildWithGrotti()
})

afterEach(async () => {
  await on.close()
})

const rebuilt = async (fake: ReturnType<typeof createFakeGrotti>) => {
  await on.close()
  on = await buildWithGrotti(createFakeGrottiHttp(fake))
}

const at = (
  name:
    | 'connectGrotti'
    | 'disconnectGrotti'
    | 'finishGrotti'
    | 'getGrotti'
    | 'moveToGrotti'
    | 'chooseGrottiHousehold',
) => ({
  method: apiRoutes[name].method,
  path: apiRoutes[name].path(),
})

const connecting = (cookie: string, address = 'grotti.example') =>
  on.call(at('connectGrotti'), cookie, { address })

const nonceOf = (response: { headers: Record<string, unknown> }): string =>
  /sage_grotti=[^;]*/u.exec(String(response.headers['set-cookie']))?.[0] ?? ''

const finishing = (query: string, ...cookies: string[]) =>
  on.call({ method: 'GET', path: `${apiRoutes.finishGrotti.path()}?${query}` }, cookies.join('; '))

const setOff = async (cookie: string) => {
  const started = await connecting(cookie)
  expect(started.statusCode).toBe(200)

  return { nonce: nonceOf(started), query: on.server.allow(started.json().authorize_url) }
}

const connect = async (cookie: string) => {
  const { nonce, query } = await setOff(cookie)

  return (await finishing(query, cookie, nonce)).headers.location
}

const current = async (cookie: string) => (await on.call(at('getGrotti'), cookie)).json<GrottiResponse>()

const untilWorking = (cookie: string) =>
  vi.waitFor(async () => expect((await current(cookie)).connection?.state).toBe('working'), 5000)

const choose = (cookie: string, household_id = 'house', on_both = 'add_ours') =>
  on.call(at('chooseGrottiHousehold'), cookie, { household_id, on_both })

const settingNow = () => grottiSettingFor(on.db)

describe('connecting Grotti', () => {
  it('goes to Grotti and back, and moves the pantry once the organiser has said where to', async () => {
    const elin = await on.someone(['admin'], 'Elin')

    const started = await connecting(elin.cookie)
    const asked = new URL(started.json().authorize_url)
    expect(`${asked.origin}${asked.pathname}`).toBe(`${GROTTI_ADDRESS}/oauth/authorize`)
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'app_1',
      redirect_uri: 'https://burn.example/api/admin/grotti/callback',
      scope: 'lists:write pantry:write people:act households:write',
      code_challenge_method: 'S256',
    })
    expect(String(started.headers['set-cookie'])).toMatch(
      /HttpOnly; SameSite=Lax; Path=\/api\/admin\/grotti/u,
    )

    const back = await finishing(on.server.allow(started.json().authorize_url), elin.cookie, nonceOf(started))
    expect(back.statusCode).toBe(302)
    expect(back.headers.location).toBe('/admin/grotti?grotti=connected')
    expect(String(back.headers['set-cookie'])).toMatch(/sage_grotti=;.*Max-Age=0/u)

    expect((await current(elin.cookie)).connection?.state).toBe('choosing')
    expect((await choose(elin.cookie)).statusCode).toBe(200)
    await untilWorking(elin.cookie)
    expect((await current(elin.cookie)).connection).toMatchObject({
      address: GROTTI_ADDRESS,
      state: 'working',
      trouble: null,
      household: { id: 'house', name: 'The house' },
      households: [],
      connected_by_name: 'Elin',
      connected_at: START.toISOString(),
      move: { running: false, problem: null },
    })
  })

  it('refuses an address that is not a secure one', async () => {
    const elin = await on.someone(['admin'])

    expect((await connecting(elin.cookie, 'http://grotti.example')).statusCode).toBe(400)
    expect(on.server.requests).toEqual([])
  })

  it('says so when nobody answers there', async () => {
    const elin = await on.someone(['admin'])
    const answer = await connecting(elin.cookie, 'elsewhere.example')

    expect(answer.statusCode).toBe(503)
    expect(answer.json()).toEqual({ error: 'grotti_unreachable' })
  })

  it('takes a state once', async () => {
    const elin = await on.someone(['admin'])
    const { nonce, query } = await setOff(elin.cookie)

    expect((await finishing(query, elin.cookie, nonce)).headers.location).toMatch(/connected$/u)
    expect((await finishing(query, elin.cookie, nonce)).headers.location).toMatch(/failed$/u)
  })

  it.each([
    ['one that is too old', GROTTI_STATE_TTL_SECONDS * 1000 + 1, 'failed'],
    ['one that is not yet too old', GROTTI_STATE_TTL_SECONDS * 1000 - 1000, 'connected'],
  ])('looks at the age of a state: %s', async (_what, ms, outcome) => {
    const elin = await on.someone(['admin'])
    const { nonce, query } = await setOff(elin.cookie)
    on.later(ms)

    expect((await finishing(query, elin.cookie, nonce)).headers.location).toBe(
      `/admin/grotti?grotti=${outcome}`,
    )
  })

  it('refuses another browser, another organiser and a state nobody made', async () => {
    const [elin, bo] = [await on.someone(['admin']), await on.someone(['admin'])]

    const first = await setOff(elin.cookie)
    expect((await finishing(first.query, elin.cookie, 'sage_grotti=other')).headers.location).toMatch(
      /failed$/u,
    )
    const second = await setOff(elin.cookie)
    expect((await finishing(second.query, bo.cookie, second.nonce)).headers.location).toMatch(/failed$/u)
    expect((await finishing('code=a&state=b', elin.cookie, second.nonce)).headers.location).toMatch(
      /failed$/u,
    )

    expect(await settingNow()).toBeUndefined()
    expect(on.server.requests.filter(({ body }) => body?.includes('authorization_code'))).toEqual([])
  })

  it('says so when Grotti, where it is known already, does not answer', async () => {
    const elin = await on.someone(['admin'])
    await setOff(elin.cookie)
    on.server.goesDown(true)

    expect((await connecting(elin.cookie)).statusCode).toBe(503)
  })

  it('says when the person said no', async () => {
    const elin = await on.someone(['admin'])
    const { nonce, query } = await setOff(elin.cookie)
    const state = new URLSearchParams(query).get('state') ?? ''

    const back = await finishing(`error=access_denied&state=${state}`, elin.cookie, nonce)
    expect(back.headers.location).toBe('/admin/grotti?grotti=refused')
    expect(await settingNow()).toBeUndefined()
    expect(await on.db.select().from(grottiState)).toEqual([])
  })

  it('says when Grotti would not give any tokens', async () => {
    const elin = await on.someone(['admin'])
    const { nonce, query } = await setOff(elin.cookie)
    on.server.end()

    expect((await finishing(query, elin.cookie, nonce)).headers.location).toMatch(/failed$/u)
    expect(await settingNow()).toBeUndefined()
  })

  it('gives the tokens back when it may not do enough', async () => {
    await rebuilt(createFakeGrotti({ rights: ['lists:write', 'pantry:write', 'households:write'] }))
    const elin = await on.someone(['admin'])

    expect(await connect(elin.cookie)).toBe('/admin/grotti?grotti=missing-rights')
    expect(on.server.revoked).toEqual(['refresh-1'])
    expect(await settingNow()).toBeUndefined()
  })

  it('does without the right to add rooms', async () => {
    await rebuilt(createFakeGrotti({ rights: ['lists:write', 'pantry:write', 'people:act'] }))
    const elin = await on.someone(['admin'])

    expect(await connect(elin.cookie)).toBe('/admin/grotti?grotti=connected')
  })

  it('tells nobody a token, neither in an answer nor in the log', async () => {
    const elin = await on.someone(['admin'])
    const { nonce, query } = await setOff(elin.cookie)
    const back = await finishing(query, elin.cookie, nonce)
    await choose(elin.cookie)
    await untilWorking(elin.cookie)
    const shown = [
      back.body,
      back.headers.location,
      JSON.stringify(await current(elin.cookie)),
      ...on.lines,
    ].join()
    const params = new URLSearchParams(query)

    expect(shown).toContain('/api/admin/grotti/callback')
    expect(shown).not.toMatch(/access-1|refresh-1/u)
    expect(shown).not.toContain(params.get('state'))
    expect(shown).not.toContain(params.get('code'))
  })
})

describe('connecting again', () => {
  const connected = async () => {
    const elin = await on.someone(['admin'])
    await connect(elin.cookie)
    await choose(elin.cookie)
    await untilWorking(elin.cookie)

    return elin
  }

  it('keeps the household, the move and the lists, and takes the old connection away', async () => {
    const elin = await connected()
    const burn = await on.given.burn()
    await on.given.tied(burn, on.fake.addList('Food').id)
    const before = await settingNow()
    await on.db.update(grottiSetting).set({ trouble: 'stopped', highest_seen: 7 })
    const id = await on.given.thing('Lanterns', { grotti_thing_id: 'thing-1', grotti_seq: 5000 })

    expect(await connect(elin.cookie)).toMatch(/connected$/u)
    expect((await on.db.select().from(pantryItem).where(eq(pantryItem.id, id)))[0]?.grotti_seq).toBe(5000)

    expect(on.server.revoked).toEqual(['refresh-1'])
    expect(await settingNow()).toMatchObject({
      client_id: 'app_1',
      household_id: 'house',
      moved_at: before?.moved_at,
      highest_seen: 7,
      trouble: null,
    })
    expect(await on.db.select().from(grottiList)).toHaveLength(1)
  })

  it('is the same app to Grotti each time, so that nothing is asked for twice', async () => {
    const elin = await connected()
    const before = await settingNow()

    await connect(elin.cookie)

    const after = await settingNow()
    expect(after?.client_id).toBe(before?.client_id)
    expect(after?.connection_id).not.toBe(before?.connection_id)
  })

  it('is the same app also after it was disconnected, when Grotti could not be told', async () => {
    const elin = await connected()
    on.server.goesDown(true)
    expect((await on.call(at('disconnectGrotti'), elin.cookie)).json()).toEqual({ has_ended: false })
    on.server.goesDown(false)

    await connect(elin.cookie)

    expect((await settingNow())?.client_id).toBe('app_1')
  })

  it('is a new app when Grotti has forgotten the one it was', async () => {
    const elin = await connected()
    on.server.forgetsApps()

    expect(await connect(elin.cookie)).toMatch(/connected$/u)

    expect((await settingNow())?.client_id).toBe('app_2')
  })

  it('starts over when the household is no longer among those of the person', async () => {
    const elin = await connected()
    const burn = await on.given.burn()
    await on.given.tied(burn, on.fake.addList('Food').id)
    await on.db.update(grottiSetting).set({ household_id: 'sold' })

    await connect(elin.cookie)
    await choose(elin.cookie)
    await untilWorking(elin.cookie)

    expect(await settingNow()).toMatchObject({ household_id: 'house' })
    expect(await on.db.select().from(grottiList)).toEqual([])
    expect((await on.db.select().from(eventShopping))[0]?.list_id).toBeNull()
  })
})

describe('choosing the household and moving there', () => {
  const choosing = async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection({
      ...on.server.issue(),
      household_id: null,
      household_name: null,
      moved_at: null,
      connected_by: elin.id,
    })

    return elin
  }

  it('offers the households of the person, and moves to the one that is chosen', async () => {
    const elin = await choosing()
    expect((await current(elin.cookie)).connection).toMatchObject({
      state: 'choosing',
      household: null,
      households: [{ id: 'house', name: 'The house' }],
    })
    expect((await on.call(at('moveToGrotti'), elin.cookie)).statusCode).toBe(409)
    expect((await choose(elin.cookie, 'neighbours')).statusCode).toBe(400)

    const chosen = await choose(elin.cookie, 'house')
    expect(chosen.statusCode).toBe(200)
    expect(chosen.json().connection).toMatchObject({ household: { id: 'house', name: 'The house' } })
    await untilWorking(elin.cookie)

    expect((await choose(elin.cookie, 'house')).statusCode).toBe(409)
    expect((await on.call(at('moveToGrotti'), elin.cookie)).statusCode).toBe(409)
  })

  it('keeps what Grotti has when the pantry was copied there, and needs to be told', async () => {
    const elin = await choosing()
    const boxes = on.fake.addPlace('Boxes', 'Cellar')
    on.fake.count(on.fake.addThing('Rice'), { place_id: boxes.id, level: 'some', amount: 5, unit: 'kg' })
    const [room] = await on.db
      .insert(pantryPlace)
      .values({ id: 'cellar', order: 90, name: 'Dry cellar' })
      .returning()
    const id = await on.given.thing('Rice', {
      stock_level: 'some',
      stock_amount: 5,
      counted_at: '2026-01-01T08:00:00.000Z',
    })
    await on.db.insert(pantryItemPlace).values({ item_id: id, place_id: room?.id ?? '', spot: 'A' })
    const unsaid = await on.call(at('chooseGrottiHousehold'), elin.cookie, { household_id: 'house' })
    expect(unsaid.statusCode).toBe(400)

    expect((await choose(elin.cookie, 'house', 'keep_theirs')).statusCode).toBe(200)
    await untilWorking(elin.cookie)

    expect((await on.db.select().from(pantryItem).where(eq(pantryItem.id, id)))[0]?.stock_amount).toBe(5)
    expect(on.fake.places.map(({ name }) => name)).not.toContain('Dry cellar')
  })

  it('offers none when Grotti does not answer', async () => {
    const elin = await choosing()
    on.server.goesDown(true)

    expect((await current(elin.cookie)).connection).toMatchObject({ households: [], trouble: 'unreachable' })
    expect((await choose(elin.cookie, 'house')).statusCode).toBe(503)
  })

  it('says that Grotti cannot be reached when its lists took too long, instead of showing none', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    expect((await current(elin.cookie)).connection?.trouble).toBeNull()
    on.server.neverAnswers('/api/lists')

    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
      advanceTimeDelta: 500,
    })
    const slow = await current(elin.cookie)
    vi.useRealTimers()

    expect(slow).toMatchObject({ connection: { trouble: 'unreachable' }, lists: [] })
  })

  it('goes on with a move that a restart broke off', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection({
      ...on.server.issue(),
      moved_at: null,
      move_problem: 'Grotti did not answer.',
    })
    expect((await current(elin.cookie)).connection).toMatchObject({
      state: 'moving',
      move: { running: false, problem: 'Grotti did not answer.' },
    })

    expect((await on.call(at('moveToGrotti'), elin.cookie)).statusCode).toBe(200)
    await untilWorking(elin.cookie)
  })
})

const bellOf = async (cookie: string) =>
  (
    await on.call({ method: 'GET', path: apiRoutes.getMyNotifications.path() }, cookie)
  ).json<NotificationsResponse>()

describe('telling the organisers that it has stopped', () => {
  it('rings the bell of each of them once, and of nobody else', async () => {
    const [kim, salt, member, applicant] = [
      await on.someone(['admin']),
      await on.someone(['admin', 'member'], 'Salt'),
      await on.someone(['member'], 'Saffron'),
      await on.someone([]),
    ]
    await on.given.connection(on.server.issue())
    await on.app.grotti.tick()
    expect((await bellOf(kim.cookie)).notifications).toEqual([])

    on.server.end()
    for (const _ of [1, 2, 3]) await on.app.grotti.tick()

    for (const { cookie } of [kim, salt]) {
      expect((await bellOf(cookie)).notifications).toEqual([
        expect.objectContaining({
          category: 'grotti_trouble',
          body: expect.stringContaining('no longer let in by Grotti'),
          link: '/admin/grotti',
        }),
      ])
    }
    for (const { cookie } of [member, applicant]) expect((await bellOf(cookie)).notifications).toEqual([])
  })

  it('says which list is gone, for which burn', async () => {
    const kim = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    on.fake.addThing('Rice')
    const food = on.fake.addList('Food')
    const burn = await on.given.burn()
    await on.given.tied(burn, food.id)
    await on.given.line(await on.given.sitting(burn))
    on.fake.lists.splice(0, 1, { ...food, gone: true })
    for (const _ of [1, 2]) await on.app.grotti.tick()

    expect((await bellOf(kim.cookie)).notifications.map(({ body }) => body)).toEqual([
      expect.stringContaining('The shopping list Food for Autumn burn is gone in Grotti'),
    ])
  })

  it('notices that a list is gone within an hour, though nobody has opened it or changed a sitting', async () => {
    const kim = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    on.fake.addThing('Rice')
    const food = on.fake.addList('Food')
    await on.given.tied(await on.given.burn(), food.id)
    for (const _ of [1, 2]) await on.app.grotti.tick()

    const asked = () => on.server.requests.filter(({ url }) => url.endsWith(`/api/lists/${food.id}`)).length
    expect(asked()).toBe(1)

    on.fake.lists.splice(0, 1, { ...food, gone: true })
    await on.app.grotti.tick()
    expect((await bellOf(kim.cookie)).notifications).toEqual([])

    on.later(60 * 60 * 1000)
    await on.app.grotti.tick()
    expect((await bellOf(kim.cookie)).notifications).toHaveLength(1)
  })

  it('uses a list again within an hour of its being shared again, though nobody has opened it', async () => {
    const kim = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    on.fake.addThing('Rice')
    const food = on.fake.addList('Food')
    await on.given.tied(await on.given.burn(), food.id)
    const listNow = async () => (await current(kim.cookie)).burns[0]?.list

    on.fake.lists.splice(0, 1, { ...food, gone: true })
    await on.app.grotti.tick()
    expect(await listNow()).toMatchObject({ gone: true })

    on.fake.lists.splice(0, 1, food)
    on.later(60 * 60 * 1000 - 1)
    await on.app.grotti.tick()
    expect(await listNow()).toMatchObject({ gone: true })

    on.later(1)
    await on.app.grotti.tick()
    expect(await listNow()).toMatchObject({ gone: false })
    expect((await bellOf(kim.cookie)).notifications).toHaveLength(1)
  })

  it('asks about a list that is still gone once an hour, and tells of it once', async () => {
    const kim = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    on.fake.addThing('Rice')
    const food = on.fake.addList('Food')
    await on.given.tied(await on.given.burn(), food.id)
    await on.given.thing('Candles', {
      need_more_at: START.toISOString(),
      need_more_list_id: food.id,
      need_more_item_id: 'item-1',
    })
    on.fake.lists.splice(0, 1, { ...food, gone: true })
    const asked = () => on.server.requests.filter(({ url }) => url.endsWith(`/api/lists/${food.id}`)).length

    for (const hour of [1, 2, 3]) {
      for (const _ of [1, 2]) await on.app.grotti.tick()
      expect(asked()).toBe(hour)
      on.later(60 * 60 * 1000)
    }
    expect((await bellOf(kim.cookie)).notifications).toHaveLength(1)
  })

  it('leaves the list of a burn that has ended alone', async () => {
    await on.given.connection(on.server.issue())
    on.fake.addThing('Rice')
    const [ended, today] = [on.fake.addList('Ended'), on.fake.addList('Today')]
    const day = START.toISOString().slice(0, 10)
    await on.given.tied(await on.given.burn({ start_date: '2026-01-01', end_date: '2026-01-02' }), ended.id)
    await on.given.tied(await on.given.burn({ end_date: day }), today.id)
    await on.app.grotti.tick()

    const read = on.server.requests.filter(
      ({ method, url }) => method === 'GET' && url.includes('/api/lists/'),
    )
    expect(read.map(({ url }) => url.split('/').at(-1))).toEqual([today.id])
  })
})

describe('a copy of the database that is started beside the live one', () => {
  const quieted = () => on.db.run(sql.raw(statementForACopy()))

  const opened = async (cookie: string, burn: string) => {
    await on.app.grotti.tick()
    const pantry = await on.call({ method: 'GET', path: apiRoutes.getPantry.path() }, cookie)
    const shopping = await on.call({ method: 'GET', path: apiRoutes.getShoppingList.path(burn) }, cookie)

    return { pantry: pantry.json<PantryListResponse>(), shopping: shopping.json<ShoppingListResponse>() }
  }

  it('asks nothing of Grotti and tells nobody after the statement in the docs, and shows its copy', async () => {
    const kim = await on.someone(['admin', 'member'])
    await on.given.connection(on.server.issue())
    on.fake.addThing('Rice')
    const burn = await on.given.burn()
    await on.given.tied(burn, on.fake.addList('Food').id, 2)
    const sitting = await on.given.sitting(burn)
    await on.given.line(sitting)
    const live = await opened(kim.cookie, burn)
    const asked = on.server.requests.length
    expect(live.shopping.list?.items.map(({ name }) => name)).toEqual(['Saffron'])

    quieted()
    await on.given.line(sitting, { name: 'Candles' })
    const copy = await opened(kim.cookie, burn)

    expect(on.server.requests).toHaveLength(asked)
    expect(copy.pantry).toEqual({
      items: live.pantry.items,
      grotti: { ...live.pantry.grotti, trouble: 'stopped' },
    })
    expect(copy.shopping.list).toEqual({ ...live.shopping.list, trouble: 'stopped' })
    expect((await bellOf(kim.cookie)).notifications).toEqual([])
    expect(await settingNow()).toMatchObject({ access_token: '', refresh_token: '' })
  })

  it('is left as it is by that statement when nothing was connected', async () => {
    quieted()

    expect(await settingNow()).toBeUndefined()
  })
})

describe('disconnecting', () => {
  it('gives the tokens back and keeps the pantry as it was', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    await on.given.tied(await on.given.burn(), on.fake.addList('Food').id)
    const id = await on.given.thing('Lanterns', {
      grotti_thing_id: 'thing-1',
      need_more_at: START.toISOString(),
      need_more_list_id: 'list-1',
      need_more_item_id: 'item-1',
    })

    expect((await on.call(at('disconnectGrotti'), elin.cookie)).json()).toEqual({ has_ended: true })

    expect(on.server.revoked).toEqual(['refresh-1'])
    expect(await current(elin.cookie)).toMatchObject({ connection: null, lists: [], burns: [{ list: null }] })
    expect(await on.db.select().from(grottiList)).toEqual([])
    expect((await on.db.select().from(pantryItem).where(eq(pantryItem.id, id)))[0]).toMatchObject({
      grotti_thing_id: 'thing-1',
      need_more_at: START.toISOString(),
      need_more_list_id: 'list-1',
      need_more_item_id: 'item-1',
    })
  })

  it('gives them back also when it has stopped, since a right may only have been taken away', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection({ ...on.server.issue(), trouble: 'stopped' })

    expect((await on.call(at('disconnectGrotti'), elin.cookie)).json()).toEqual({ has_ended: true })
    expect(on.server.revoked).toEqual(['refresh-1'])
  })

  it('does not reach Grotti from a copy whose tokens were emptied, and has nothing left to end', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection({ access_token: '', refresh_token: '', trouble: 'stopped' })

    expect((await on.call(at('disconnectGrotti'), elin.cookie)).json()).toEqual({ has_ended: true })
    expect(on.server.requests).toEqual([])
    expect(on.server.revoked).toEqual([])
    expect(await settingNow()).toBeUndefined()
  })

  it('works when Grotti does not answer, and when nothing is connected', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    on.server.goesDown(true)

    expect((await on.call(at('disconnectGrotti'), elin.cookie)).json()).toEqual({ has_ended: false })
    expect((await on.call(at('disconnectGrotti'), elin.cookie)).json()).toEqual({ has_ended: true })
    expect(await settingNow()).toBeUndefined()
  })
})

describe('the list of a burn', () => {
  const tie = (cookie: string, burn: string, body: object) =>
    on.call({ method: 'PUT', path: apiRoutes.setBurnShoppingList.path(burn) }, cookie, body)

  it('is chosen, made or taken away', async () => {
    const elin = await on.someone(['admin'])
    await on.given.connection(on.server.issue())
    const [later, sooner] = [
      await on.given.burn({ name: 'Later', end_date: '2026-12-01' }),
      await on.given.burn({ name: 'Sooner' }),
    ]
    await on.given.burn({ name: 'Ended', start_date: '2026-01-01', end_date: '2026-01-02' })
    const food = on.fake.addList('Food')

    const chosen = await tie(elin.cookie, sooner, { list_id: food.id })
    expect(chosen.json()).toMatchObject({
      lists: [{ id: food.id, name: 'Food' }],
      burns: [
        { event_id: sooner, name: 'Sooner', list: { id: food.id, name: 'Food', gone: false } },
        { event_id: later, name: 'Later', list: null },
      ],
    })

    const made = await tie(elin.cookie, later, { name: 'Winter food' })
    expect(made.json<GrottiResponse>().burns[1]?.list?.name).toBe('Winter food')
    expect(on.fake.lists.map(({ name }) => name)).toEqual(['Food', 'Winter food'])

    const without = await tie(elin.cookie, sooner, { list_id: null })
    expect(without.json<GrottiResponse>().burns[0]?.list).toBeNull()
  })

  it('has to be one of the household, for a burn that has not ended, with Grotti working', async () => {
    const elin = await on.someone(['admin'])
    const burn = await on.given.burn()
    const food = on.fake.addList('Food')
    expect((await tie(elin.cookie, burn, { list_id: food.id })).statusCode).toBe(409)

    await on.given.connection(on.server.issue())
    const ended = await on.given.burn({ start_date: '2026-01-01', end_date: '2026-01-02' })
    expect((await tie(elin.cookie, burn, { list_id: 'elsewhere' })).statusCode).toBe(400)
    expect((await tie(elin.cookie, ended, { list_id: food.id })).statusCode).toBe(404)
    expect((await tie(elin.cookie, burn, { list_id: food.id, name: 'Both' })).statusCode).toBe(400)
    expect((await tie(elin.cookie, burn, { list_id: food.id })).statusCode).toBe(200)

    on.server.goesDown(true)
    expect((await tie(elin.cookie, burn, { name: 'More' })).statusCode).toBe(503)
  })
})

describe('who may do any of this', () => {
  const routes = () => [
    at('getGrotti'),
    at('connectGrotti'),
    at('finishGrotti'),
    at('chooseGrottiHousehold'),
    at('moveToGrotti'),
    at('disconnectGrotti'),
    { method: 'PUT' as const, path: apiRoutes.setBurnShoppingList.path('burn') },
  ]

  it('is only an organiser', async () => {
    const [applicant, member, admin] = [
      await on.someone([]),
      await on.someone(['member']),
      await on.someone(['admin']),
    ]

    for (const route of routes()) {
      const payload = route.method === 'GET' ? undefined : {}
      expect((await on.call(route, undefined, payload)).statusCode, route.path).toBe(401)
      expect((await on.call(route, applicant.cookie, payload)).statusCode, route.path).toBe(403)
      expect((await on.call(route, member.cookie, payload)).statusCode, route.path).toBe(403)
      expect([401, 403], route.path).not.toContain((await on.call(route, admin.cookie, payload)).statusCode)
    }
  })
})
