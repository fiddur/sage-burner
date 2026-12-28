import type { Method } from './api.ts'

const TIMEOUT_MS = 15_000
export const MOST_BYTES = 20 * 1024 * 1024

export interface GrottiRequest {
  method: Method
  url: string
  headers: Record<string, string>
  body?: string
}

export interface GrottiReply {
  status: number
  body: unknown
}

export type GrottiHttp = (request: GrottiRequest) => Promise<GrottiReply | undefined>

const textOf = async (response: Response): Promise<string | undefined> => {
  if (response.body === null) return ''

  const chunks: Uint8Array[] = []
  let size = 0

  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > MOST_BYTES) return undefined
    chunks.push(chunk)
  }

  return Buffer.concat(chunks).toString('utf8')
}

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export const httpsGrotti: GrottiHttp = async ({ method, url, headers, body }) => {
  try {
    const response = await fetch(url, {
      method,
      headers: { accept: 'application/json', ...headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body === undefined ? {} : { body }),
    })
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel()

      return undefined
    }

    const text = await textOf(response)

    return text === undefined ? undefined : { status: response.status, body: jsonOf(text) }
  } catch {
    return undefined
  }
}

const LOOPBACK: readonly string[] = ['localhost', '127.0.0.1', '[::1]']

export const grottiAddressOf = (typed: string): string | undefined => {
  const trimmed = typed.trim()
  if (trimmed === '') return undefined

  const whole = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!URL.canParse(whole)) return undefined

  const { protocol, hostname, username, password, origin } = new URL(whole)
  if (hostname === '' || username !== '' || password !== '') return undefined
  if (protocol === 'https:') return origin

  return protocol === 'http:' && LOOPBACK.includes(hostname) ? origin : undefined
}
