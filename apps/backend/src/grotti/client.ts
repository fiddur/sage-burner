import type { z } from 'zod'

import { createHash } from 'node:crypto'

import type { Households, Lists, Me, Server, Tokens } from './answers.ts'
import type { Answered, Asked, AskGrotti } from './http.ts'

import {
  EndedSchema,
  HouseholdsSchema,
  ListsSchema,
  MeSchema,
  RegistrationSchema,
  ServerSchema,
  TokensSchema,
} from './answers.ts'

const MAX_SAID = 300

export const GROTTI_RIGHTS = ['lists:write', 'pantry:write', 'people:act'] as const

export type Trouble =
  | 'ended'
  | 'signed_out'
  | 'not_allowed'
  | 'not_found'
  | 'conflict'
  | 'deleted'
  | 'too_many'
  | 'unreachable'
  | 'elsewhere'
  | 'unexpected'

export interface Failed {
  why: Trouble
  status?: number
  said?: string
}

export type Outcome<T> = { ok: T } | { failed: Failed }

interface Call extends Asked {
  origin: string
  address: string
  secrets?: readonly string[]
  whyOf?: (answer: Answered) => Trouble
}

const troubles: Readonly<Record<number, Trouble>> = {
  401: 'signed_out',
  403: 'not_allowed',
  404: 'not_found',
  409: 'conflict',
  410: 'deleted',
  429: 'too_many',
}

const whyByStatus = ({ status }: Answered): Trouble =>
  status >= 500 ? 'unreachable' : (troubles[status] ?? 'unexpected')

const readAs = <Schema extends z.ZodType>(schema: Schema, body: string): z.output<Schema> | undefined => {
  try {
    return schema.safeParse(JSON.parse(body)).data
  } catch {
    return undefined
  }
}

const inForm = (value: string): string => new URLSearchParams({ value }).toString().slice('value='.length)

const saidWithout = (secrets: readonly string[], text: string): { said?: string } => {
  const said = secrets
    .filter((secret) => secret !== '')
    .flatMap((secret) => [secret, inForm(secret)])
    .reduce((kept, secret) => kept.replaceAll(secret, '[hidden]'), text)
    .trim()
    .slice(0, MAX_SAID)

  return said === '' ? {} : { said }
}

const nameAndMessage = (failure: unknown): string[] =>
  failure instanceof Error ? [`${failure.name}: ${failure.message}`] : []

const wordsOf = (failure: unknown): string =>
  [failure, failure instanceof Error ? failure.cause : undefined].flatMap(nameAndMessage).join(', ')

const answerTo = async (
  ask: AskGrotti,
  { origin, address, secrets = [], whyOf = whyByStatus, headers, ...asked }: Call,
): Promise<Outcome<Answered>> => {
  try {
    const answer = await ask(new URL(address, origin), {
      ...asked,
      headers: { accept: 'application/json', ...headers },
    })
    const { status, body } = answer
    if (status >= 200 && status < 300) return { ok: answer }

    return { failed: { why: whyOf(answer), status, ...saidWithout(secrets, body) } }
  } catch (failure) {
    return { failed: { why: 'unreachable', ...saidWithout(secrets, wordsOf(failure)) } }
  }
}

const readAnswer = async <Schema extends z.ZodType>(
  ask: AskGrotti,
  schema: Schema,
  call: Call,
): Promise<Outcome<z.output<Schema>>> => {
  const answered = await answerTo(ask, call)
  if ('failed' in answered) return answered

  const read = readAs(schema, answered.ok.body)

  return read === undefined ? { failed: { why: 'unexpected', status: answered.ok.status } } : { ok: read }
}

const serverAt = async (ask: AskGrotti, origin: string): Promise<Outcome<Server>> => {
  const found = await readAnswer(ask, ServerSchema, {
    origin,
    address: '/.well-known/oauth-authorization-server',
  })
  if ('failed' in found) return found

  const elsewhere = Object.values(found.ok)
    .map((address) => new URL(address).origin)
    .find((one) => one !== origin)

  return elsewhere === undefined ? found : { failed: { why: 'elsewhere', ...saidWithout([], elsewhere) } }
}

const register = (ask: AskGrotti, origin: string, address: string, redirect_uri: string) =>
  readAnswer(ask, RegistrationSchema, {
    origin,
    address,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Sage Burner', redirect_uris: [redirect_uri] }),
  })

const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url')

export const askForApproval = async (
  ask: AskGrotti,
  given: { origin: string; redirect_uri: string; state: string; verifier: string; client_id?: string },
): Promise<Outcome<{ client_id: string; issuer: string; url: string }>> => {
  const { origin, redirect_uri, state, verifier } = given
  const server = await serverAt(ask, origin)
  if ('failed' in server) return server

  const { issuer, authorization_endpoint, registration_endpoint } = server.ok
  const client =
    given.client_id === undefined
      ? await register(ask, origin, registration_endpoint, redirect_uri)
      : { ok: { client_id: given.client_id } }
  if ('failed' in client) return client

  const { client_id } = client.ok
  const url = new URL(authorization_endpoint)
  const fields = {
    response_type: 'code',
    client_id,
    redirect_uri,
    scope: GROTTI_RIGHTS.join(' '),
    state,
    code_challenge: challengeOf(verifier),
    code_challenge_method: 'S256',
  }
  for (const [field, value] of Object.entries(fields)) url.searchParams.set(field, value)

  return { ok: { client_id, issuer, url: url.href } }
}

const asForm = (fields: Record<string, string>) =>
  ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  }) as const

const whyNoTokens = (answer: Answered): Trouble =>
  answer.status === 400 && readAs(EndedSchema, answer.body) !== undefined ? 'ended' : whyByStatus(answer)

const tokensFor = async (
  ask: AskGrotti,
  origin: string,
  fields: Record<string, string>,
  secrets: readonly string[],
): Promise<Outcome<Tokens>> => {
  const server = await serverAt(ask, origin)
  if ('failed' in server) return server

  return readAnswer(ask, TokensSchema, {
    origin,
    address: server.ok.token_endpoint,
    ...asForm(fields),
    secrets,
    whyOf: whyNoTokens,
  })
}

export const exchangeCode = (
  ask: AskGrotti,
  given: { origin: string; client_id: string; redirect_uri: string; code: string; verifier: string },
): Promise<Outcome<Tokens>> => {
  const { origin, client_id, redirect_uri, code, verifier } = given

  return tokensFor(
    ask,
    origin,
    { grant_type: 'authorization_code', client_id, redirect_uri, code, code_verifier: verifier },
    [code, verifier],
  )
}

export const renewTokens = (
  ask: AskGrotti,
  { origin, client_id, refresh_token }: { origin: string; client_id: string; refresh_token: string },
): Promise<Outcome<Tokens>> =>
  tokensFor(ask, origin, { grant_type: 'refresh_token', client_id, refresh_token }, [refresh_token])

export const revokeToken = async (
  ask: AskGrotti,
  { origin, token }: { origin: string; token: string },
): Promise<Outcome<true>> => {
  const server = await serverAt(ask, origin)
  if ('failed' in server) return server

  const answered = await answerTo(ask, {
    origin,
    address: server.ok.revocation_endpoint,
    ...asForm({ token }),
    secrets: [token],
  })

  return 'failed' in answered ? answered : { ok: true }
}

export interface Access {
  origin: string
  access_token: string
}

const readWithToken = <Schema extends z.ZodType>(
  ask: AskGrotti,
  { origin, access_token }: Access,
  address: string,
  schema: Schema,
): Promise<Outcome<z.output<Schema>>> =>
  readAnswer(ask, schema, {
    origin,
    address,
    headers: { authorization: `Bearer ${access_token}` },
    secrets: [access_token],
  })

export const whoAmI = (ask: AskGrotti, access: Access): Promise<Outcome<Me>> =>
  readWithToken(ask, access, '/api/me', MeSchema)

export const listsOf = (ask: AskGrotti, access: Access): Promise<Outcome<Lists>> =>
  readWithToken(ask, access, '/api/lists', ListsSchema)

export const householdsOf = (ask: AskGrotti, access: Access): Promise<Outcome<Households>> =>
  readWithToken(ask, access, '/api/households', HouseholdsSchema)
