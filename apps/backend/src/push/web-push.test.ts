import { createECDH, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { describe, expect, it } from 'vitest'
import webpush from 'web-push'

import { deliverWithWebPush, generateVAPIDKeys, outcomeFor } from './web-push.ts'

const aWebPushError = (statusCode: number) =>
  new webpush.WebPushError('rejected', statusCode, {}, '', 'https://push.example/one')

describe('outcomeFor', () => {
  it('treats 404 and 410 as the browser having thrown the subscription away', () => {
    expect(outcomeFor(aWebPushError(404))).toBe('gone')
    expect(outcomeFor(aWebPushError(410))).toBe('gone')
  })

  it('keeps the subscription for anything else the service says', () => {
    for (const status of [400, 401, 403, 413, 429, 500, 502, 503]) {
      expect(outcomeFor(aWebPushError(status)), String(status)).toBe('failed')
    }
  })

  it('keeps it for a failure that is not the push service at all', () => {
    expect(outcomeFor(new Error('getaddrinfo ENOTFOUND'))).toBe('failed')
    expect(outcomeFor(undefined)).toBe('failed')
  })
})

describe('a push service that never answers', () => {
  it('is given up on, and the subscription is kept', async () => {
    const silent = createServer()
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const address = silent.address()
    if (address === null || typeof address === 'string') throw new Error('it listens on a port')
    const browser = createECDH('prime256v1')
    const subscription = {
      endpoint: `https://127.0.0.1:${address.port}/one`,
      p256dh: browser.generateKeys('base64url'),
      auth: randomBytes(16).toString('base64url'),
    }

    try {
      const deliver = deliverWithWebPush('mailto:noreply@sage-burner.invalid', 50)
      expect(await deliver(subscription, 'hello', generateVAPIDKeys())).toBe('failed')
    } finally {
      silent.close()
    }
  }, 2000)
})
