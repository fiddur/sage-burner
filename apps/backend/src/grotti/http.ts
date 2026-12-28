const PATIENCE_MS = 10_000
const MOST_BYTES = 10_000_000

export interface Asked {
  method?: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'
  headers?: Record<string, string>
  body?: string
  patience_ms?: number
}

export interface Answered {
  status: number
  body: string
}

export type AskGrotti = (url: URL, asked?: Asked) => Promise<Answered>

const textOf = async ({ body }: Response): Promise<string> => {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body ?? []) {
    size += chunk.byteLength
    if (size > MOST_BYTES) throw new Error(`The answer is larger than ${MOST_BYTES} bytes`)
    chunks.push(chunk)
  }

  return Buffer.concat(chunks).toString('utf8')
}

export const askOverHttps: AskGrotti = async (url, { patience_ms = PATIENCE_MS, ...asked } = {}) => {
  const response = await fetch(url, {
    ...asked,
    redirect: 'manual',
    signal: AbortSignal.timeout(patience_ms),
  })

  return { status: response.status, body: await textOf(response) }
}
