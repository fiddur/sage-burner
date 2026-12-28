import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import type { Outcome, Trouble } from './client.ts'
import type { Answered, Asked, AskGrotti } from './http.ts'

import {
  askForApproval,
  exchangeCode,
  householdsOf,
  listsOf,
  renewTokens,
  revokeToken,
  whoAmI,
} from './client.ts'
import { fakeGrotti } from './fake.testing.ts'

const ORIGIN = 'https://grotti.example'
const BACK = 'https://burn.example/api/grotti/callback'
const VERIFIER = 'verifier-that-is-long-enough-to-be-one-0123456789'
const STATE = 'state-1'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const LISTS = [
  { id: 'list-1', name: 'Veckohandling', household_id: 'house-1', left: 3, ticked: 1 },
  { id: 'list-2', name: 'Presents', household_id: null, left: 0, ticked: 0 },
]
const HOUSEHOLDS = [
  { id: 'house-1', name: 'Ekbacken' },
  { id: 'house-2', name: 'Stugan' },
]

const start = () => {
  const clock = { time: Date.parse('2026-12-28T12:00:00Z') }
  const grotti = fakeGrotti({ now: () => new Date(clock.time), lists: LISTS, households: HOUSEHOLDS })

  return { clock, grotti }
}

type Grotti = ReturnType<typeof start>['grotti']

const got = <T>(outcome: Outcome<T>): T => {
  if ('failed' in outcome) throw new Error(`it failed: ${JSON.stringify(outcome.failed)}`)

  return outcome.ok
}

const whyOf = (outcome: Outcome<unknown>): Trouble | 'ok' => ('failed' in outcome ? outcome.failed.why : 'ok')

const asking = { origin: ORIGIN, redirect_uri: BACK, state: STATE, verifier: VERIFIER }

const approved = async ({ ask, approve }: Grotti, picks?: Parameters<Grotti['approve']>[1]) => {
  const { client_id, url } = got(await askForApproval(ask, asking))
  const code = new URL(approve(url, picks)).searchParams.get('code') ?? ''

  return { origin: ORIGIN, client_id, redirect_uri: BACK, code, verifier: VERIFIER }
}

const connected = async (grotti: Grotti, picks?: Parameters<Grotti['approve']>[1]) => {
  const given = await approved(grotti, picks)
  const tokens = got(await exchangeCode(grotti.ask, given))
  const renew = (refresh_token: string) =>
    renewTokens(grotti.ask, { origin: ORIGIN, client_id: given.client_id, refresh_token })
  const meWith = (access_token: string) => whoAmI(grotti.ask, { origin: ORIGIN, access_token })

  return { ...tokens, given, renew, meWith, access: { origin: ORIGIN, access_token: tokens.access_token } }
}

const METADATA = {
  issuer: ORIGIN,
  authorization_endpoint: `${ORIGIN}/oauth/authorize`,
  token_endpoint: `${ORIGIN}/oauth/token`,
  registration_endpoint: `${ORIGIN}/oauth/register`,
  revocation_endpoint: `${ORIGIN}/oauth/revoke`,
}

const isMetadata = (url: URL): boolean => url.pathname === '/.well-known/oauth-authorization-server'

const answeringMetadata = (metadata: unknown, ask: AskGrotti): AskGrotti => {
  const described = { status: 200, body: JSON.stringify(metadata) }

  return (url, asked) => (isMetadata(url) ? Promise.resolve(described) : ask(url, asked))
}

const answering = (answer: Answered): AskGrotti => answeringMetadata(METADATA, () => Promise.resolve(answer))

const calls = {
  register: (ask: AskGrotti) => askForApproval(ask, asking),
  exchange: (ask: AskGrotti) =>
    exchangeCode(ask, {
      origin: ORIGIN,
      client_id: 'app_1',
      redirect_uri: BACK,
      code: 'secret code/1',
      verifier: 'secret verifier/1',
    }),
  renew: (ask: AskGrotti) =>
    renewTokens(ask, { origin: ORIGIN, client_id: 'app_1', refresh_token: 'secret refresh/1' }),
  revoke: (ask: AskGrotti) => revokeToken(ask, { origin: ORIGIN, token: 'secret token/1' }),
  whoAmI: (ask: AskGrotti) => whoAmI(ask, { origin: ORIGIN, access_token: 'secret access/1' }),
  listsOf: (ask: AskGrotti) => listsOf(ask, { origin: ORIGIN, access_token: 'secret access/1' }),
  householdsOf: (ask: AskGrotti) => householdsOf(ask, { origin: ORIGIN, access_token: 'secret access/1' }),
}

const everyCall: [string, (ask: AskGrotti) => Promise<Outcome<unknown>>][] = Object.entries(calls)

describe('asking a person to let Sage in', () => {
  it('goes from the approval to what the person picked', async () => {
    const { grotti } = start()
    const { access, expires_in } = await connected(grotti, { lists: ['list-1'], households: ['house-1'] })

    expect(expires_in).toBe(3600)
    expect(await whoAmI(grotti.ask, access)).toEqual({
      ok: {
        name: 'Wren',
        rights: ['lists:read', 'lists:add', 'lists:write', 'pantry:read', 'pantry:write', 'people:act'],
      },
    })
    expect(await listsOf(grotti.ask, access)).toEqual({ ok: { lists: [LISTS[0]] } })
    expect(await householdsOf(grotti.ask, access)).toEqual({ ok: { households: [HOUSEHOLDS[0]] } })
  })

  it('builds an approve address with exactly these parameters', async () => {
    const { grotti } = start()
    const { client_id, issuer, url } = got(await askForApproval(grotti.ask, asking))
    const { origin, pathname, searchParams } = new URL(url)

    expect(client_id).toMatch(/^app_/)
    expect(issuer).toBe(ORIGIN)
    expect(`${origin}${pathname}`).toBe(`${ORIGIN}/oauth/authorize`)
    expect(Object.fromEntries(searchParams)).toEqual({
      response_type: 'code',
      client_id,
      redirect_uri: BACK,
      scope: 'lists:write pantry:write people:act',
      state: STATE,
      code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
      code_challenge_method: 'S256',
    })
  })

  it('keeps the query that the approve address already has', async () => {
    const { grotti } = start()
    const authorization_endpoint = `${ORIGIN}/oauth/authorize?theme=dark`
    const ask = answeringMetadata({ ...METADATA, authorization_endpoint }, grotti.ask)
    const { searchParams } = new URL(got(await askForApproval(ask, asking)).url)

    expect(searchParams.get('theme')).toBe('dark')
    expect(searchParams.get('state')).toBe(STATE)
  })

  it('registers as Sage Burner, with the address to come back to', async () => {
    const { grotti } = start()
    await askForApproval(grotti.ask, asking)

    expect(grotti.asked).toEqual([
      {
        address: `${ORIGIN}/.well-known/oauth-authorization-server`,
        headers: { accept: 'application/json' },
      },
      {
        address: `${ORIGIN}/oauth/register`,
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Sage Burner', redirect_uris: [BACK] }),
      },
    ])
  })

  it('uses the client it is given, and registers nothing', async () => {
    const { grotti } = start()
    const { client_id } = got(await askForApproval(grotti.ask, asking))
    const before = grotti.asked.length
    const again = got(await askForApproval(grotti.ask, { ...asking, client_id }))

    expect(again.client_id).toBe(client_id)
    expect(new URL(again.url).searchParams.get('client_id')).toBe(client_id)
    expect(grotti.asked.slice(before).map(({ address }) => address)).toEqual([
      `${ORIGIN}/.well-known/oauth-authorization-server`,
    ])
  })

  it('comes back with a code, or with a no', async () => {
    const { grotti } = start()
    const { url } = got(await askForApproval(grotti.ask, asking))
    const paramsOf = (address: string) => Object.fromEntries(new URL(address).searchParams)

    expect(grotti.approve(url).startsWith(`${BACK}?`)).toBe(true)
    expect(paramsOf(grotti.approve(url))).toEqual({ code: expect.any(String), state: STATE, iss: ORIGIN })
    expect(paramsOf(grotti.deny(url))).toEqual({ error: 'access_denied', state: STATE, iss: ORIGIN })
  })

  it('may be given less than it asked for', async () => {
    const { grotti } = start()
    const { access } = await connected(grotti, { rights: ['lists:write'] })

    expect(got(await whoAmI(grotti.ask, access)).rights).toEqual(['lists:read', 'lists:add', 'lists:write'])
    expect(got(await listsOf(grotti.ask, access)).lists).toHaveLength(2)
    expect(await householdsOf(grotti.ask, access)).toEqual({
      failed: { why: 'not_allowed', status: 403, said: expect.stringContaining('Needs pantry:read') },
    })

    const pantry = await connected(grotti, { rights: ['pantry:write'] })
    expect(got(await householdsOf(grotti.ask, pantry.access)).households).toHaveLength(2)
    expect(await listsOf(grotti.ask, pantry.access)).toEqual({
      failed: { why: 'not_allowed', status: 403, said: expect.stringContaining('Needs lists:read') },
    })
  })
})

describe('a server that names another', () => {
  it.each(Object.keys(METADATA))('is refused when it is the %s, and nothing more is asked', async (field) => {
    const { grotti } = start()
    const ask = answeringMetadata({ ...METADATA, [field]: 'https://evil.example/oauth' }, grotti.ask)
    const elsewhere = { failed: { why: 'elsewhere', said: 'https://evil.example' } }

    for (const call of [calls.register, calls.exchange, calls.renew, calls.revoke]) {
      expect(await call(ask)).toEqual(elsewhere)
    }
    expect(grotti.asked).toEqual([])
  })

  it('is let through when every address is its own', async () => {
    const { grotti } = start()

    expect(whyOf(await askForApproval(answeringMetadata(METADATA, grotti.ask), asking))).toBe('ok')
  })
})

describe('the code', () => {
  it('works once, and a second try ends what it gave', async () => {
    const { grotti } = start()
    const { access, given } = await connected(grotti)
    expect(whyOf(await whoAmI(grotti.ask, access))).toBe('ok')

    expect(whyOf(await exchangeCode(grotti.ask, given))).toBe('ended')
    expect(whyOf(await whoAmI(grotti.ask, access))).toBe('signed_out')
  })

  it.each([
    [2 * MINUTE - SECOND, 'ok'],
    [2 * MINUTE, 'ended'],
  ])('after %i ms is %s', async (waited, why) => {
    const { clock, grotti } = start()
    const given = await approved(grotti)
    clock.time += waited

    expect(whyOf(await exchangeCode(grotti.ask, given))).toBe(why)
  })

  it.each([{ verifier: 'another' }, { redirect_uri: 'https://burn.example/other' }])(
    'is spent by a wrong try with %j',
    async (wrong) => {
      const { grotti } = start()
      const given = await approved(grotti)

      expect(whyOf(await exchangeCode(grotti.ask, { ...given, ...wrong }))).toBe('ended')
      expect(whyOf(await exchangeCode(grotti.ask, given))).toBe('ended')
    },
  )

  it('is spent by another client, but not by one that Grotti does not know', async () => {
    const { grotti } = start()
    const given = await approved(grotti)
    const other = got(await askForApproval(grotti.ask, asking))
    const later = await approved(grotti)

    expect(whyOf(await exchangeCode(grotti.ask, { ...given, client_id: other.client_id }))).toBe('ended')
    expect(whyOf(await exchangeCode(grotti.ask, given))).toBe('ended')
    expect(whyOf(await exchangeCode(grotti.ask, { ...later, client_id: 'app_unknown' }))).toBe('ended')
    expect(whyOf(await exchangeCode(grotti.ask, later))).toBe('ok')
  })
})

describe('the tokens', () => {
  it('last an hour, and are renewed', async () => {
    const { clock, grotti } = start()
    const { access_token, refresh_token, renew, meWith } = await connected(grotti)
    clock.time += HOUR - SECOND
    expect(whyOf(await meWith(access_token))).toBe('ok')
    clock.time += SECOND
    expect(whyOf(await meWith(access_token))).toBe('signed_out')

    const second = got(await renew(refresh_token))
    expect(second.refresh_token).not.toBe(refresh_token)
    expect(whyOf(await meWith(second.access_token))).toBe('ok')
  })

  it('are the same again when the answer was lost', async () => {
    const { clock, grotti } = start()
    const { refresh_token, renew, meWith } = await connected(grotti)
    grotti.loseNextAnswer()
    expect(await renew(refresh_token)).toEqual({
      failed: { why: 'unreachable', said: 'TypeError: fetch failed' },
    })

    clock.time += 2 * DAY
    const second = got(await renew(refresh_token))
    expect(got(await renew(refresh_token))).toEqual(second)
    expect(whyOf(await meWith(second.access_token))).toBe('ok')
    expect(whyOf(await renew(second.refresh_token))).toBe('ok')
  })

  it.each([
    [MINUTE, 'ok'],
    [MINUTE + SECOND, 'ended'],
  ])('once used, asked for again %i ms after the renewal, are %s', async (waited, why) => {
    const { clock, grotti } = start()
    const { refresh_token, renew, meWith } = await connected(grotti)
    const second = got(await renew(refresh_token))
    await meWith(second.access_token)
    clock.time += waited

    expect(whyOf(await renew(refresh_token))).toBe(why)
    expect(whyOf(await meWith(second.access_token))).toBe(why === 'ok' ? 'ok' : 'signed_out')
  })

  it('end at once when an older refresh token comes back', async () => {
    const { grotti } = start()
    const { refresh_token, renew, meWith } = await connected(grotti)
    const second = got(await renew(refresh_token))
    const third = got(await renew(second.refresh_token))
    expect(whyOf(await meWith(third.access_token))).toBe('ok')

    expect(await renew(refresh_token)).toEqual({
      failed: { why: 'ended', status: 400, said: '{"error":"invalid_grant"}' },
    })
    expect(whyOf(await meWith(third.access_token))).toBe('signed_out')
    expect(whyOf(await renew(third.refresh_token))).toBe('ended')
  })

  it.each([
    [90 * DAY - SECOND, 'ok'],
    [90 * DAY, 'ended'],
  ])('not renewed for %i ms are %s', async (waited, why) => {
    const { clock, grotti } = start()
    const { refresh_token, renew } = await connected(grotti)
    clock.time += waited

    expect(whyOf(await renew(refresh_token))).toBe(why)
  })

  it.each([
    [100_000_000, 'ok'],
    [100_000_001, 'unexpected'],
    [0, 'unexpected'],
  ])('that last %i seconds are %s', async (expires_in, why) => {
    const body = JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in })

    expect(whyOf(await calls.renew(answering({ status: 200, body })))).toBe(why)
  })

  it('can be given back', async () => {
    const { grotti } = start()
    const { access_token, refresh_token, renew, meWith } = await connected(grotti)

    expect(await revokeToken(grotti.ask, { origin: ORIGIN, token: 'made-up' })).toEqual({ ok: true })
    expect(whyOf(await meWith(access_token))).toBe('ok')
    expect(await revokeToken(grotti.ask, { origin: ORIGIN, token: refresh_token })).toEqual({ ok: true })
    expect(whyOf(await meWith(access_token))).toBe('signed_out')
    expect(whyOf(await renew(refresh_token))).toBe('ended')
  })

  it('are worth nothing when the person has ended it in Grotti', async () => {
    const { grotti } = start()
    const { access_token, refresh_token, renew, meWith } = await connected(grotti)
    grotti.disconnect()

    expect(whyOf(await meWith(access_token))).toBe('signed_out')
    expect(whyOf(await renew(refresh_token))).toBe('ended')
  })

  it('still work after the server has been down', async () => {
    const { grotti } = start()
    const { access_token, refresh_token, renew, meWith } = await connected(grotti)
    grotti.down(true)
    expect(whyOf(await meWith(access_token))).toBe('unreachable')
    expect(whyOf(await renew(refresh_token))).toBe('unreachable')
    grotti.down(false)

    expect(whyOf(await meWith(access_token))).toBe('ok')
    expect(whyOf(await renew(refresh_token))).toBe('ok')
  })
})

describe('an answer that is not the one asked for', () => {
  const statuses: [number, Trouble][] = [
    [302, 'unexpected'],
    [400, 'unexpected'],
    [401, 'signed_out'],
    [403, 'not_allowed'],
    [404, 'not_found'],
    [409, 'conflict'],
    [410, 'deleted'],
    [418, 'unexpected'],
    [429, 'too_many'],
    [500, 'unreachable'],
    [503, 'unreachable'],
  ]

  it.each(statuses)('%i is %s, with what the server said', async (status, why) => {
    const ask = answering({ status, body: 'because' })

    for (const [, call] of everyCall) {
      expect(await call(ask)).toEqual({ failed: { why, status, said: 'because' } })
    }
  })

  it.each(['invalid_grant', 'invalid_client'])('%s ends it, only from the token endpoint', async (error) => {
    const ask = answering({ status: 400, body: JSON.stringify({ error }) })

    expect(whyOf(await calls.exchange(ask))).toBe('ended')
    expect(whyOf(await calls.renew(ask))).toBe('ended')
    expect(whyOf(await calls.revoke(ask))).toBe('unexpected')
    expect(whyOf(await calls.whoAmI(ask))).toBe('unexpected')
  })

  it('does not end it for another 400, or for the same word with another status', async () => {
    const other = answering({ status: 400, body: JSON.stringify({ error: 'invalid_request' }) })
    const failing = answering({ status: 500, body: JSON.stringify({ error: 'invalid_grant' }) })

    expect(whyOf(await calls.renew(other))).toBe('unexpected')
    expect(whyOf(await calls.renew(failing))).toBe('unreachable')
  })

  it.each(['<html>welcome</html>', '{}', '{"access_token":"secret-token"}', ''])(
    'with a 200 that does not read, says nothing of it: %j',
    async (body) => {
      for (const [name, call] of everyCall) {
        if (name === 'revoke') continue
        expect(await call(answering({ status: 200, body }))).toEqual({
          failed: { why: 'unexpected', status: 200 },
        })
      }
    },
  )

  it('is unexpected when the server does not describe itself', async () => {
    const ask = answeringMetadata({ issuer: ORIGIN }, () => Promise.reject(new Error('asked anyway')))

    expect(await calls.renew(ask)).toEqual({ failed: { why: 'unexpected', status: 200 } })
  })

  it('keeps at most 300 characters', async () => {
    const outcome = await calls.whoAmI(answering({ status: 500, body: 'a'.repeat(1000) }))

    expect(outcome).toEqual({ failed: { why: 'unreachable', status: 500, said: 'a'.repeat(300) } })
  })
})

describe('what a failure says', () => {
  const everythingIn = (url: URL, asked: Asked = {}): string =>
    [url.href, ...Object.values(asked.headers ?? {}), asked.body ?? ''].join(' ')

  const rejecting = answeringMetadata(METADATA, (url, asked) =>
    Promise.reject(new Error(everythingIn(url, asked))),
  )
  const echoing = answeringMetadata(METADATA, (url, asked) =>
    Promise.resolve({ status: 500, body: everythingIn(url, asked) }),
  )

  it.each(everyCall)('never holds a token, a code or a verifier: %s', async (_name, call) => {
    for (const ask of [rejecting, echoing]) {
      const outcome = await call(ask)

      expect(outcome).toMatchObject({ failed: { said: expect.stringContaining(ORIGIN) } })
      expect(JSON.stringify(outcome)).not.toContain('secret')
    }
  })

  it('names why nobody answered, which fetch keeps in the cause', async () => {
    const cause = new Error('connect ECONNREFUSED 10.0.0.5:443, secret access/1')
    const ask = answeringMetadata(METADATA, () => Promise.reject(new TypeError('fetch failed', { cause })))

    expect(await calls.whoAmI(ask)).toEqual({
      failed: {
        why: 'unreachable',
        said: 'TypeError: fetch failed, Error: connect ECONNREFUSED 10.0.0.5:443, [hidden]',
      },
    })
  })

  it('is hidden before it is cut, so that no half of a token is left', async () => {
    const access_token = `secret${'x'.repeat(100)}`
    const ask = answering({ status: 500, body: `${'a'.repeat(280)}${access_token}` })

    expect(JSON.stringify(await whoAmI(ask, { origin: ORIGIN, access_token }))).not.toContain('secret')
  })

  it('is whole when a code is missing', async () => {
    const ask = answering({ status: 400, body: 'no code' })
    const given = { origin: ORIGIN, client_id: 'app_1', redirect_uri: BACK, code: '', verifier: VERIFIER }

    expect(await exchangeCode(ask, given)).toEqual({
      failed: { why: 'unexpected', status: 400, said: 'no code' },
    })
  })
})

describe('the person’s page in the pretend Grotti', () => {
  const wrongly: [string, string, string][] = [
    ['client_id', 'app_unknown', 'unknown_app'],
    ['redirect_uri', 'https://evil.example/back', 'wrong_address'],
    ['response_type', 'token', 'unsupported_response_type'],
    ['code_challenge_method', 'plain', 'invalid_request'],
    ['code_challenge', '', 'invalid_request'],
  ]

  it.each(wrongly)('refuses an address with another %s', async (field, value, error) => {
    const { grotti } = start()
    const url = new URL(got(await askForApproval(grotti.ask, asking)).url)
    expect(() => grotti.approve(url.href)).not.toThrow()
    url.searchParams.set(field, value)

    expect(() => grotti.approve(url.href)).toThrow(error)
    expect(() => grotti.deny(url.href)).toThrow(error)
  })

  it('gives no right that was not asked for', async () => {
    const { grotti } = start()
    const { url } = got(await askForApproval(grotti.ask, asking))

    expect(() => grotti.approve(url, { rights: ['server:write'] })).toThrow('has not asked')
  })

  it('refuses to register an app without an address to come back to', async () => {
    const { grotti } = start()
    const register = (description: unknown) =>
      grotti.ask(new URL('/oauth/register', ORIGIN), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(description),
      })

    expect((await register({ client_name: 'Sage Burner' })).status).toBe(400)
    expect((await register({ client_name: 'Sage Burner', redirect_uris: [BACK] })).status).toBe(201)
  })
})
