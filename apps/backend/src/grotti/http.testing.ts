import type { FakeGrotti } from './fake.testing.ts'
import type { GrottiHttp, GrottiReply, GrottiRequest } from './http.ts'

import { createFakeGrotti } from './fake.testing.ts'
import { challengeOf } from './oauth.ts'

export const GROTTI_ADDRESS = 'https://grotti.example'

const failing = (status: number, error: string): GrottiReply => ({ status, body: { error } })

export const createFakeGrottiHttp = (fake: FakeGrotti = createFakeGrotti()) => {
  const requests: GrottiRequest[] = []
  const revoked: string[] = []
  const codes = new Map<string, { challenge: string; client_id: string }>()
  let clients = 0
  let issued = 0
  let down = false
  let ended = false
  let outdated = false
  let has_forgotten = false

  const tokens = (): GrottiReply => {
    issued += 1
    outdated = false

    return {
      status: 200,
      body: { access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: 3600 },
    }
  }

  const tokenFor = (form: URLSearchParams): GrottiReply => {
    if (has_forgotten) return failing(401, 'invalid_client')
    if (ended) return failing(400, 'invalid_grant')
    if (form.get('grant_type') === 'refresh_token') {
      return form.get('refresh_token') === `refresh-${issued}` ? tokens() : failing(400, 'invalid_grant')
    }

    const code = codes.get(form.get('code') ?? '')
    codes.delete(form.get('code') ?? '')

    return code !== undefined &&
      code.client_id === form.get('client_id') &&
      code.challenge === challengeOf(form.get('code_verifier') ?? '')
      ? tokens()
      : failing(400, 'invalid_grant')
  }

  const oauth = (path: string, body: string): GrottiReply => {
    if (path === '/oauth/register') {
      clients += 1
      has_forgotten = false

      return { status: 201, body: { client_id: `app_${clients}` } }
    }

    const form = new URLSearchParams(body)
    if (path === '/oauth/token') return tokenFor(form)

    revoked.push(form.get('token') ?? '')

    return { status: 200, body: {} }
  }

  let silent_at: string | undefined

  const http: GrottiHttp = async (request) => {
    requests.push(request)
    if (down) return undefined

    const { origin, pathname, search } = new URL(request.url)
    if (origin !== GROTTI_ADDRESS) return undefined
    if (pathname.startsWith('/oauth/')) return oauth(pathname, request.body ?? '')

    if (outdated || request.headers.authorization !== `Bearer access-${issued}`) {
      return failing(401, 'not_signed_in')
    }

    if (pathname === silent_at) return await new Promise<undefined>(() => undefined)

    const body: unknown = request.body === undefined ? undefined : JSON.parse(request.body)
    const answer = await fake.ask({ method: request.method, path: `${pathname}${search}`, body })
    if (answer.ok) return { status: 200, body: answer.value }

    return answer.why === 'refused' ? failing(answer.status, answer.code) : undefined
  }

  return {
    http,
    fake,
    requests,
    revoked,
    allow: (authorize_url: string): string => {
      const asked = new URL(authorize_url).searchParams
      const code = `code-${codes.size + 1}-${issued}`
      codes.set(code, {
        challenge: asked.get('code_challenge') ?? '',
        client_id: asked.get('client_id') ?? '',
      })

      return `code=${code}&state=${asked.get('state') ?? ''}`
    },
    issue: () => {
      issued += 1

      return { access_token: `access-${issued}`, refresh_token: `refresh-${issued}` }
    },
    outdate: () => {
      outdated = true
    },
    end: () => {
      ended = true
      outdated = true
    },
    forgetsApps: () => {
      has_forgotten = true
    },
    neverAnswers: (path: string) => {
      silent_at = path
    },
    goesDown: (is_down: boolean) => {
      down = is_down
    },
    renewals: () =>
      requests.filter(({ url, body }) => url.endsWith('/oauth/token') && body?.includes('refresh_token='))
        .length,
  }
}
