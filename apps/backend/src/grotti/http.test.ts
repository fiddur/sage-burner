import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'

import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { askOverHttps } from './http.ts'

const LIMIT = 10_000_000
const CHUNK = Buffer.alloc(1_000_000, 'a')

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const serving = async (listener: RequestListener): Promise<URL> => {
  const server = createServer(listener)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  )

  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the server has no port')

  return new URL(`http://127.0.0.1:${address.port}/`)
}

const readAll = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk)

  return Buffer.concat(chunks).toString('utf8')
}

const sendBytes = (response: ServerResponse, bytes: number): void => {
  for (let sent = 0; sent < bytes; sent += CHUNK.length) response.write(CHUNK.subarray(0, bytes - sent))
  response.end()
}

describe('asking a Grotti server', () => {
  it('sends the method, the headers and the body, and answers the status and the body', async () => {
    const url = await serving(async (request, response) => {
      const { method, url: path, headers } = request
      const { authorization } = headers
      const body = await readAll(request)
      response.writeHead(409).end(JSON.stringify({ method, path, authorization, body }))
    })

    const { status, body } = await askOverHttps(new URL('/api/things?q=ägg', url), {
      method: 'PATCH',
      headers: { authorization: 'Bearer token-1' },
      body: 'två ägg',
    })

    expect(status).toBe(409)
    expect(JSON.parse(body)).toEqual({
      method: 'PATCH',
      path: '/api/things?q=%C3%A4gg',
      authorization: 'Bearer token-1',
      body: 'två ägg',
    })
  })

  it('gets when nothing else is said', async () => {
    const url = await serving((request, response) => response.end(request.method))

    expect(await askOverHttps(url)).toEqual({ status: 200, body: 'GET' })
  })

  it('answers a redirect as it is, and never goes there', async () => {
    const seen: (string | undefined)[] = []
    const url = await serving((request, response) => {
      seen.push(request.url)
      if (request.url === '/from') response.writeHead(302, { location: '/to' }).end('over there')
      else response.end('followed')
    })

    expect(await askOverHttps(new URL('/from', url))).toEqual({ status: 302, body: 'over there' })
    expect(seen).toEqual(['/from'])
  })

  it('reads a body that is as large as it may be', async () => {
    const url = await serving((_request, response) => sendBytes(response, LIMIT))

    expect((await askOverHttps(url)).body).toHaveLength(LIMIT)
  })

  it('stops at a body that is larger', async () => {
    const url = await serving((_request, response) => sendBytes(response, LIMIT + 1))

    await expect(askOverHttps(url)).rejects.toThrow('larger than 10000000 bytes')
  })

  it('keeps a character whose bytes come in two chunks', async () => {
    const [first, ...rest] = Buffer.from('ägg')
    const url = await serving((_request, response) => {
      response.write(Buffer.from([first ?? 0]))
      setTimeout(() => response.end(Buffer.from(rest)), 20)
    })

    expect((await askOverHttps(url)).body).toBe('ägg')
  })

  it('gives up on a server that never answers', async () => {
    const url = await serving(() => undefined)

    await expect(askOverHttps(url, { patience_ms: 50 })).rejects.toThrow('timeout')
  })

  it('gives up on a server that stops in the middle of an answer', async () => {
    const url = await serving((_request, response) => {
      response.writeHead(200)
      response.write('{"lists":')
    })

    await expect(askOverHttps(url, { patience_ms: 200 })).rejects.toThrow('timeout')
  })

  it('rejects when nobody is there', async () => {
    const url = await serving(() => undefined)
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))

    await expect(askOverHttps(url)).rejects.toThrow('fetch failed')
  })
})
