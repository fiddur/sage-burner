import { describe, expect, it } from 'vitest'

import { converted, quantitiesSaid, summedIn, unitSaid } from './units.ts'

describe('unitSaid', () => {
  it('says a unit from Grotti in English', () => {
    expect(unitSaid('st')).toBe('pcs')
    expect(unitSaid('påse')).toBe('bag')
    expect(unitSaid('Kg')).toBe('kg')
  })

  it('counts pieces when there is no unit', () => {
    expect(unitSaid(null)).toBe('pcs')
    expect(unitSaid(' ')).toBe('pcs')
  })

  it('leaves a unit of somebody’s own as it was written', () => {
    expect(unitSaid('Bucket')).toBe('Bucket')
  })
})

describe('converted', () => {
  it('turns a weight into another weight and a volume into another volume', () => {
    expect(converted({ amount: 500, unit: 'g' }, 'kg')).toBe(0.5)
    expect(converted({ amount: 1.5, unit: 'l' }, 'dl')).toBe(15)
  })

  it('does not turn a weight into a volume, or packets into pieces', () => {
    expect(converted({ amount: 1, unit: 'kg' }, 'l')).toBeUndefined()
    expect(converted({ amount: 1, unit: 'pkt' }, 'pcs')).toBeUndefined()
  })

  it('knows a unit of somebody’s own only as itself', () => {
    expect(converted({ amount: 2, unit: 'bucket' }, 'Bucket')).toBe(2)
    expect(converted({ amount: 2, unit: 'bucket' }, 'kg')).toBeUndefined()
  })
})

describe('summedIn', () => {
  it('adds up what can be said in the unit', () => {
    expect(
      summedIn(
        [
          { amount: 0.1, unit: 'kg' },
          { amount: 200, unit: 'g' },
        ],
        'kg',
      ),
    ).toBe(0.3)
  })

  it('has no sum when one of them cannot be said in it', () => {
    expect(
      summedIn(
        [
          { amount: 1, unit: 'kg' },
          { amount: 2, unit: 'pkt' },
        ],
        'kg',
      ),
    ).toBeUndefined()
  })
})

describe('quantitiesSaid', () => {
  it('says each of them, without digits nobody can weigh', () => {
    expect(
      quantitiesSaid([
        { amount: 12.3456, unit: 'kg' },
        { amount: 1.256, unit: 'l' },
      ]),
    ).toBe('12.3 kg + 1.26 l')
  })
})
