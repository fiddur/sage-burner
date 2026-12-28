import { describe, expect, it } from 'vitest'

import { grottiOrigin } from './address.ts'

describe('the address of a Grotti server', () => {
  it.each([
    ['https://grotti.example.org', 'https://grotti.example.org'],
    ['  https://grotti.example.org  ', 'https://grotti.example.org'],
    ['grotti.example.org', 'https://grotti.example.org'],
    ['grotti.example.org:8443', 'https://grotti.example.org:8443'],
    ['https://Grotti.Example.org:443', 'https://grotti.example.org'],
    ['https://grotti.example.org/lists/1?tab=all#top', 'https://grotti.example.org'],
    ['grotti.example.org/lists/1', 'https://grotti.example.org'],
  ])('reads %j as %j', (typed, origin) => {
    expect(grottiOrigin(typed)).toBe(origin)
  })

  it.each(['', '   ', 'https://', 'not an address', 'https://grotti.example.org:notaport'])(
    'does not read %j',
    (typed) => {
      expect(grottiOrigin(typed)).toBeUndefined()
    },
  )

  it.each([
    'https://wren@grotti.example.org',
    'https://wren:secret@grotti.example.org',
    'https://:secret@grotti.example.org',
    'wren:secret@grotti.example.org',
  ])('refuses a name or a password in it: %j', (typed) => {
    expect(grottiOrigin(typed)).toBeUndefined()
  })

  it.each(['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000'])(
    'takes http on this machine: %j',
    (typed) => {
      expect(grottiOrigin(`${typed}/setup`)).toBe(typed)
    },
  )

  it.each([
    'http://grotti.example.org',
    'http://localhost.example.org',
    'http://192.168.1.10',
    'ftp://localhost',
    'ftp://grotti.example.org',
    'file:///etc/passwd',
    'javascript://localhost/%0Aalert(1)',
  ])('refuses any other scheme than https elsewhere: %j', (typed) => {
    expect(grottiOrigin(typed)).toBeUndefined()
  })

  it.each(['https://192.168.1.10', 'https://10.0.0.5:8443', 'https://grotti.local', 'https://localhost'])(
    'allows a private address over https, as the mail server may have: %j',
    (typed) => {
      expect(grottiOrigin(typed)).toBe(typed)
    },
  )
})
