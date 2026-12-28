import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

import type { Households, Lists, Tokens } from './answers.ts'
import type { Answered, Asked, AskGrotti } from './http.ts'

import { mintToken } from '../tokens.ts'

const MINUTE = 60 * 1000
const CODE_LASTS = 2 * MINUTE
const ACCESS_LASTS = 60 * MINUTE
const REFRESH_LASTS = 90 * 24 * 60 * MINUTE
const HONEST_MISTAKE = MINUTE

const METADATA = '/.well-known/oauth-authorization-server'

const APP_RIGHTS = [
  'lists:read',
  'lists:add',
  'lists:write',
  'pantry:read',
  'pantry:write',
  'recipes:read',
  'households:write',
  'server:write',
  'people:act',
]

const INCLUDES: Readonly<Record<string, readonly string[]>> = {
  'lists:write': ['lists:read', 'lists:add'],
  'pantry:write': ['pantry:read'],
}

const everyRightIn = (given: readonly string[]): string[] =>
  APP_RIGHTS.filter((right) => given.some((one) => one === right || INCLUDES[one]?.includes(right)))

const DescriptionSchema = z.object({
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string()).min(1),
})

type Client = z.output<typeof DescriptionSchema>

type Fields = Record<string, string | undefined>

interface Given {
  tokens: Tokens
  access_ends: number
  refresh_ends: number
  renewed_at: number
  is_used: boolean
}

interface Connection {
  client_id: string
  redirect_uri: string
  code_challenge: string
  code: string
  code_ends: number
  rights: readonly string[]
  lists: readonly string[]
  households: readonly string[]
  given?: Given
  earlier_refresh?: string
  spent: string[]
}

interface Picks {
  rights?: readonly string[]
  lists?: readonly string[]
  households?: readonly string[]
}

const challengeOf = (verifier = ''): string => createHash('sha256').update(verifier).digest('base64url')

const answered = (status: number, body: unknown): Answered => ({ status, body: JSON.stringify(body) })

const headerOf = ({ headers }: Asked, name: string): string => new Headers(headers).get(name) ?? ''

const formIn = (asked: Asked): Fields | undefined =>
  headerOf(asked, 'content-type') === 'application/x-www-form-urlencoded'
    ? Object.fromEntries(new URLSearchParams(asked.body))
    : undefined

const NOT_READ = answered(415, { error: 'bad_request' })

const connectionsAt = (now: () => Date) => {
  const connections = new Set<Connection>()
  const time = () => now().getTime()
  const which = (is_it: (one: Connection) => boolean) => [...connections].find(is_it)

  const end = (found: Connection): undefined => {
    connections.delete(found)
  }

  const minted = (): Tokens => ({
    access_token: mintToken().token,
    refresh_token: mintToken().token,
    expires_in: ACCESS_LASTS / 1000,
  })

  const give = (found: Connection, tokens = minted()): Tokens => {
    const at = time()
    found.given = {
      tokens,
      access_ends: at + ACCESS_LASTS,
      refresh_ends: at + REFRESH_LASTS,
      renewed_at: at,
      is_used: false,
    }

    return tokens
  }

  const add = (approved: Omit<Connection, 'code' | 'code_ends' | 'spent'>): string => {
    const code = mintToken().token
    connections.add({ ...approved, code, code_ends: time() + CODE_LASTS, spent: [] })

    return code
  }

  const exchange = ({ code, client_id, redirect_uri, code_verifier }: Fields): Tokens | undefined => {
    const found = which((one) => one.code === code)
    if (found === undefined) return undefined

    const holds =
      found.given === undefined &&
      found.code_ends > time() &&
      found.client_id === client_id &&
      (redirect_uri === undefined || found.redirect_uri === redirect_uri) &&
      found.code_challenge === challengeOf(code_verifier)

    return holds ? give(found) : end(found)
  }

  const endIfSpent = (token: string): undefined => {
    const found = which(({ spent }) => spent.includes(token))

    return found && end(found)
  }

  const renew = ({ refresh_token = '', client_id }: Fields): Tokens | undefined => {
    const found = which(
      ({ given, earlier_refresh }) =>
        given?.tokens.refresh_token === refresh_token || earlier_refresh === refresh_token,
    )
    if (found?.given === undefined) return endIfSpent(refresh_token)

    const { tokens, refresh_ends, renewed_at, is_used } = found.given
    if (found.client_id !== client_id || refresh_ends <= time()) return undefined

    if (tokens.refresh_token === refresh_token) {
      if (found.earlier_refresh !== undefined) found.spent.push(found.earlier_refresh)
      found.earlier_refresh = refresh_token

      return give(found)
    }
    if (!is_used) return give(found, tokens)

    return time() - renewed_at > HONEST_MISTAKE ? end(found) : tokens
  }

  const revoke = ({ token = '' }: Fields): void => {
    const found = which(({ given, earlier_refresh }) =>
      [given?.tokens.access_token, given?.tokens.refresh_token, earlier_refresh].includes(token),
    )
    if (found !== undefined) end(found)
  }

  const use = (access_token: string | undefined): Connection | undefined => {
    const found = which(({ given }) => given !== undefined && given.tokens.access_token === access_token)
    if (found?.given === undefined || found.given.access_ends <= time()) return undefined
    found.given.is_used = true

    return found
  }

  return { add, exchange, renew, revoke, use, endAll: () => connections.clear() }
}

const checked = (clients: ReadonlyMap<string, Client>, endpoint: string, url: string) => {
  const { origin, pathname, searchParams } = new URL(url)
  if (`${origin}${pathname}` !== endpoint) throw new Error('not_found')

  const fields: Fields = Object.fromEntries(searchParams)
  const { client_id = '', redirect_uri = '', code_challenge = '' } = fields
  const client = clients.get(client_id)
  if (client === undefined) throw new Error('unknown_app')
  if (!client.redirect_uris.includes(redirect_uri)) throw new Error('wrong_address')
  if (fields.response_type !== 'code') throw new Error('unsupported_response_type')
  if (fields.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(code_challenge)) {
    throw new Error('invalid_request')
  }

  const back = (values: Record<string, string>): string => {
    const address = new URL(redirect_uri)
    const { state } = fields
    const said = { ...values, ...(state === undefined ? {} : { state }), iss: origin }
    for (const [field, value] of Object.entries(said)) address.searchParams.set(field, value)

    return address.href
  }

  return {
    asks: { client_id, redirect_uri, code_challenge },
    rights: everyRightIn((fields.scope ?? '').split(' ')),
    back,
  }
}

export const fakeGrotti = ({
  now,
  origin = 'https://grotti.example',
  lists = [],
  households = [],
}: {
  now: () => Date
  origin?: string
  lists?: Lists['lists']
  households?: Households['households']
}) => {
  const clients = new Map<string, Client>()
  const connections = connectionsAt(now)
  const requests: (Asked & { address: string })[] = []
  let is_down = false
  let loses_next = false

  const register = (asked: Asked): Answered => {
    if (headerOf(asked, 'content-type') !== 'application/json') return NOT_READ
    const { data } = DescriptionSchema.safeParse(JSON.parse(asked.body ?? ''))
    if (data === undefined) return answered(400, { error: 'invalid_redirect_uri' })

    const client_id = `app_${randomUUID()}`
    clients.set(client_id, data)

    return answered(201, { client_id, ...data, token_endpoint_auth_method: 'none' })
  }

  const giveTokens = (asked: Asked): Answered => {
    const form = formIn(asked)
    if (form === undefined) return NOT_READ

    const { grant_type, client_id = '' } = form
    if (grant_type !== 'authorization_code' && grant_type !== 'refresh_token') {
      return answered(400, { error: 'unsupported_grant_type' })
    }
    if (!clients.has(client_id)) return answered(400, { error: 'invalid_client' })

    const tokens = grant_type === 'refresh_token' ? connections.renew(form) : connections.exchange(form)

    return tokens === undefined
      ? answered(400, { error: 'invalid_grant' })
      : answered(200, { ...tokens, token_type: 'Bearer' })
  }

  const revoke = (asked: Asked): Answered => {
    const form = formIn(asked)
    if (form === undefined) return NOT_READ
    connections.revoke(form)

    return answered(200, {})
  }

  const forApps =
    (one_of: readonly string[], read: (found: Connection) => unknown) =>
    (asked: Asked): Answered => {
      const found = connections.use(/^Bearer +(\S+)$/i.exec(headerOf(asked, 'authorization'))?.[1])
      if (found === undefined) return answered(401, { error: 'not_signed_in' })
      if (one_of.length > 0 && !one_of.some((right) => found.rights.includes(right))) {
        return answered(403, { error: 'not_allowed', message: `Needs ${one_of.join(', ')}` })
      }

      return answered(200, read(found))
    }

  const routes: Readonly<Record<string, (asked: Asked) => Answered>> = {
    [`GET ${METADATA}`]: () =>
      answered(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        code_challenge_methods_supported: ['S256'],
      }),
    'POST /oauth/register': register,
    'POST /oauth/token': giveTokens,
    'POST /oauth/revoke': revoke,
    'GET /api/me': forApps([], ({ client_id, rights }) => ({
      id: 'wren',
      name: 'Wren',
      email: null,
      lang: 'en',
      role: null,
      app: clients.get(client_id)?.client_name ?? null,
      rights,
    })),
    'GET /api/lists': forApps(['lists:read', 'lists:add'], (found) => ({
      lists: lists.filter(({ id }) => found.lists.includes(id)),
    })),
    'GET /api/households': forApps(['pantry:read', 'households:write'], (found) => ({
      households: households.filter(({ id }) => found.households.includes(id)),
    })),
  }

  const ask: AskGrotti = async (url, asked = {}) => {
    if (is_down || url.origin !== origin) throw new TypeError('fetch failed')

    requests.push({ address: url.href, ...asked })
    const route = routes[`${asked.method ?? 'GET'} ${url.pathname}`]
    const answer = route === undefined ? answered(404, { error: 'not_found' }) : route(asked)
    if (loses_next && url.pathname !== METADATA) {
      loses_next = false
      throw new TypeError('fetch failed')
    }

    return answer
  }

  const idsOf = (all: readonly { id: string }[]) => all.map(({ id }) => id)

  return {
    ask,
    asked: requests,
    approve: (url: string, picks: Picks = {}): string => {
      const { asks, rights, back } = checked(clients, `${origin}/oauth/authorize`, url)
      const given = everyRightIn(picks.rights ?? rights)
      if (given.length === 0 || !given.every((right) => rights.includes(right))) {
        throw new Error('The app has not asked for this')
      }

      const code = connections.add({
        ...asks,
        rights: given,
        lists: picks.lists ?? idsOf(lists),
        households: picks.households ?? idsOf(households),
      })

      return back({ code })
    },
    deny: (url: string): string =>
      checked(clients, `${origin}/oauth/authorize`, url).back({ error: 'access_denied' }),
    disconnect: connections.endAll,
    down: (is_it: boolean): void => {
      is_down = is_it
    },
    loseNextAnswer: (): void => {
      loses_next = true
    },
  }
}
