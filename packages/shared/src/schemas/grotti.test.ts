import { describe, expect, it } from 'vitest'

import { shoppingPutAwaySchema } from './grotti.ts'

describe('putting the shopping away', () => {
  const CELLAR = '3b1f7c1a-52a0-4f6d-9a53-0a4c5f0d7e11'
  const salt = { item_id: 'item-1', place_id: CELLAR, amount: 2, unit: 'kg' }
  const saffron = { item_id: 'item-2', place_id: null, amount: null, unit: 'pkt' }
  const accepts = (body: unknown) => shoppingPutAwaySchema.safeParse(body).success

  it('takes one thing and several', () => {
    expect(accepts({ items: [salt], seen: 3 })).toBe(true)
    expect(accepts({ items: [salt, saffron], seen: 3 })).toBe(true)
  })

  it('refuses none at all, and more than Grotti takes at once', () => {
    const many = (length: number) => Array.from({ length }, () => saffron)

    expect(accepts({ items: [], seen: 3 })).toBe(false)
    expect(accepts({ items: many(1000), seen: 3 })).toBe(true)
    expect(accepts({ items: many(1001), seen: 3 })).toBe(false)
  })

  it('refuses a field nobody named, on a thing and beside the things', () => {
    expect(accepts({ items: [{ ...salt, spot: 'top shelf' }], seen: 3 })).toBe(false)
    expect(accepts({ items: [salt], seen: 3, spot: 'top shelf' })).toBe(false)
  })
})
