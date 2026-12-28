import { afterEach, describe, expect, it, vi } from 'vitest'

import { grottiAddressOf, httpsGrotti, MOST_BYTES } from './http.ts'

const answering = (response: Response | Error) => {
  const stub = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => {
    if (response instanceof Error) throw response

    return response
  })
  vi.stubGlobal('fetch', stub)

  return stub
}

afterEach(() => vi.unstubAllGlobals())

const ask = () =>
  httpsGrotti({ method: 'GET', url: 'https://grotti.example/api/me', headers: { authorization: 'Bearer a' } })

describe('asking Grotti over HTTPS', () => {
  it('gives the status and the JSON', async () => {
    const stub = answering(new Response('{"name":"Kim"}', { status: 200 }))

    expect(await ask()).toEqual({ status: 200, body: { name: 'Kim' } })
    expect(stub.mock.calls[0]?.[1]?.redirect).toBe('manual')
    expect(stub.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('gives a refusal as it came', async () => {
    answering(new Response('{"error":"not_found"}', { status: 404 }))

    expect(await ask()).toEqual({ status: 404, body: { error: 'not_found' } })
  })

  it('says nothing where the body is not JSON', async () => {
    answering(new Response('<h1>Hello</h1>', { status: 200 }))

    expect(await ask()).toEqual({ status: 200, body: undefined })
  })

  it('takes a redirect for no answer, so that the token goes nowhere else', async () => {
    answering(new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }))

    expect(await ask()).toBeUndefined()
  })

  it('takes a failed connection for no answer', async () => {
    answering(new Error('connect ECONNREFUSED'))

    expect(await ask()).toBeUndefined()
  })

  it('gives up on an answer that is too big', async () => {
    answering(new Response(new Uint8Array(MOST_BYTES + 1), { status: 200 }))

    expect(await ask()).toBeUndefined()
  })
})

describe('the address somebody typed', () => {
  it.each([
    ['grotti.example', 'https://grotti.example'],
    ['  https://grotti.example/lists?x=1 ', 'https://grotti.example'],
    ['grotti.example:8443', 'https://grotti.example:8443'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1:3000/', 'http://127.0.0.1:3000'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
  ])('reads %s as %s', (typed, address) => {
    expect(grottiAddressOf(typed)).toBe(address)
  })

  it.each([
    '',
    '   ',
    'http://grotti.example',
    'http://localhost.example',
    'ftp://grotti.example',
    'javascript://alert(1)',
    'https://kim:secret@grotti.example',
    'https://',
    'not an address',
  ])('refuses %j', (typed) => {
    expect(grottiAddressOf(typed)).toBeUndefined()
  })
})
