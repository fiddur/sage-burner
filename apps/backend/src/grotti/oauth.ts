import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'

import type { Answer } from './api.ts'
import type { GrottiHttp } from './http.ts'

const SCOPES = 'lists:write pantry:write people:act households:write'

const CLIENT_NAME = 'Sage Burner'

const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

const ENDED: readonly string[] = ['invalid_client', 'invalid_grant']

const registered = z.object({ client_id: z.string().min(1) })

const tokensAnswer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
})

const refusalAnswer = z.object({ error: z.string() })

export interface GrottiTokens {
  access_token: string
  refresh_token: string
  expires_at: string
}

export const newSecret = (): string => randomBytes(32).toString('base64url')

export const challengeOf = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url')

export const registerApp = async (
  http: GrottiHttp,
  address: string,
  redirect_uri: string,
): Promise<Answer<string>> => {
  const reply = await http({
    method: 'POST',
    url: `${address}/oauth/register`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: CLIENT_NAME, redirect_uris: [redirect_uri] }),
  })

  const made = registered.safeParse(reply?.body)
  if (reply !== undefined && reply.status < 300 && made.success) {
    return { ok: true, value: made.data.client_id }
  }

  const refused = refusalAnswer.safeParse(reply?.body)

  return reply?.status === 400 && refused.success
    ? { ok: false, why: 'refused', status: 400, code: refused.data.error }
    : { ok: false, why: 'unreachable' }
}

export const hasForgottenApp = async (
  http: GrottiHttp,
  { address, client_id }: { address: string; client_id: string },
): Promise<Answer<boolean>> => {
  const reply = await http({
    method: 'POST',
    url: `${address}/oauth/token`,
    headers: FORM,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id,
      refresh_token: newSecret(),
    }).toString(),
  })
  const refused = refusalAnswer.safeParse(reply?.body)

  return refused.success
    ? { ok: true, value: refused.data.error === 'invalid_client' }
    : { ok: false, why: 'unreachable' }
}

export const authorizeUrl = (
  address: string,
  asked: { client_id: string; redirect_uri: string; state: string; verifier: string },
): string => {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: asked.client_id,
    redirect_uri: asked.redirect_uri,
    scope: SCOPES,
    state: asked.state,
    code_challenge: challengeOf(asked.verifier),
    code_challenge_method: 'S256',
  })

  return `${address}/oauth/authorize?${query.toString()}`
}

const tokensFrom = async (
  { http, now }: { http: GrottiHttp; now: () => Date },
  address: string,
  form: Record<string, string>,
): Promise<Answer<GrottiTokens>> => {
  const reply = await http({
    method: 'POST',
    url: `${address}/oauth/token`,
    headers: FORM,
    body: new URLSearchParams(form).toString(),
  })

  const given = tokensAnswer.safeParse(reply?.body)
  if (reply !== undefined && reply.status < 300 && given.success) {
    const { access_token, refresh_token, expires_in } = given.data

    return {
      ok: true,
      value: {
        access_token,
        refresh_token,
        expires_at: new Date(now().getTime() + expires_in * 1000).toISOString(),
      },
    }
  }

  const refused = refusalAnswer.safeParse(reply?.body)
  const ended =
    reply !== undefined &&
    reply.status >= 400 &&
    reply.status < 500 &&
    refused.success &&
    ENDED.includes(refused.data.error)

  return { ok: false, why: ended ? 'stopped' : 'unreachable' }
}

export const exchangeCode = (
  deps: { http: GrottiHttp; now: () => Date },
  address: string,
  {
    client_id,
    redirect_uri,
    code,
    verifier,
  }: Record<'client_id' | 'code' | 'redirect_uri' | 'verifier', string>,
): Promise<Answer<GrottiTokens>> =>
  tokensFrom(deps, address, {
    grant_type: 'authorization_code',
    client_id,
    redirect_uri,
    code,
    code_verifier: verifier,
  })

export const refresh = (
  deps: { http: GrottiHttp; now: () => Date },
  { address, client_id, refresh_token }: Record<'address' | 'client_id' | 'refresh_token', string>,
): Promise<Answer<GrottiTokens>> =>
  tokensFrom(deps, address, { grant_type: 'refresh_token', client_id, refresh_token })

export const revoke = async (http: GrottiHttp, address: string, token: string): Promise<boolean> => {
  const reply = await http({
    method: 'POST',
    url: `${address}/oauth/revoke`,
    headers: FORM,
    body: new URLSearchParams({ token }).toString(),
  })

  return reply !== undefined && reply.status < 300
}
