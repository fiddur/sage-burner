import { describe, expect, it } from 'vitest'

import type { ShoppingItem } from './schemas/grotti.ts'
import type { Eater, Staying } from './shopping.ts'

import {
  cannotEat,
  grottiListText,
  grottiSections,
  haveSaid,
  headcountOn,
  placesSaid,
  reasonSaid,
  roundUp,
  scaled,
  specialKey,
  staysOver,
  wantedSaid,
} from './shopping.ts'

const staying = (over: Partial<Staying> = {}): Staying => ({
  account_id: 'a-1',
  payment_status: 'paid',
  joined_at: '2026-06-01T00:00:00.000Z',
  arrival_date: null,
  departure_date: null,
  ...over,
})

const eater = (over: Partial<Eater> = {}): Eater => ({
  account_id: 'a-1',
  name: 'Anna L',
  waiting: false,
  arrival_date: null,
  departure_date: null,
  allergy_item_ids: [],
  allergies_notes: '',
  ...over,
})

const thing = (over: Partial<Parameters<typeof haveSaid>[0]> = {}) => ({
  unit: 'kg',
  stock_level: null,
  stock_amount: null,
  ...over,
})

const names = (rows: readonly { name: string }[]) => rows.map((row) => row.name)

describe('staysOver', () => {
  it('counts a stay with no dates on it as the whole burn', () => {
    expect(staysOver(staying(), '2026-08-02')).toBe(true)
  })

  it('takes the day somebody arrives and the day they leave', () => {
    const short = staying({ arrival_date: '2026-08-02', departure_date: '2026-08-03' })

    expect(staysOver(short, '2026-08-02')).toBe(true)
    expect(staysOver(short, '2026-08-03')).toBe(true)
  })

  it('leaves out the day before somebody comes and the day after they go', () => {
    const short = staying({ arrival_date: '2026-08-02', departure_date: '2026-08-03' })

    expect(staysOver(short, '2026-08-01')).toBe(false)
    expect(staysOver(short, '2026-08-04')).toBe(false)
  })
})

describe('headcountOn', () => {
  it('counts the people whose stay covers the day', () => {
    const entries = [
      staying({ account_id: 'a-1' }),
      staying({ account_id: 'a-2', arrival_date: '2026-08-02' }),
      staying({ account_id: 'a-3', departure_date: '2026-08-01' }),
    ]

    expect(headcountOn(entries, 42, '2026-08-01')).toBe(2)
    expect(headcountOn(entries, 42, '2026-08-02')).toBe(2)
  })

  it('leaves out whoever is on the waiting list', () => {
    const entries = [
      staying({ account_id: 'a-1', joined_at: '2026-06-01T00:00:00.000Z' }),
      staying({ account_id: 'a-2', joined_at: '2026-06-02T00:00:00.000Z' }),
    ]

    expect(headcountOn(entries, 2, '2026-08-01')).toBe(2)
    expect(headcountOn(entries, 1, '2026-08-01')).toBe(1)
  })
})

describe('scaled', () => {
  it('takes the amount from what it feeds to who is there', () => {
    expect(scaled(1, 10, 34)).toBeCloseTo(3.4)
    expect(scaled(4, 10, 40)).toBe(16)
  })
})

describe('roundUp', () => {
  it('rounds a kilo and a litre up to a tenth', () => {
    expect(roundUp(0.11, 'kg')).toBe(0.2)
    expect(roundUp(3.4, 'kg')).toBe(3.4)
    expect(roundUp(1.41, 'l')).toBe(1.5)
  })

  it('rounds everything else up to a whole', () => {
    expect(roundUp(2.01, 'pcs')).toBe(3)
    expect(roundUp(2, 'pcs')).toBe(2)
    expect(roundUp(13.2, 'pkt')).toBe(14)
  })

  it('leaves a number that already lands on the step alone', () => {
    expect(roundUp(4.8, 'kg')).toBe(4.8)
    expect(roundUp(24, 'pcs')).toBe(24)
  })
})

describe('haveSaid', () => {
  it('says nothing was counted when nothing was', () => {
    expect(haveSaid(thing())).toBe('not counted')
  })

  it('names each answer the pantry has', () => {
    expect(haveSaid(thing({ stock_level: 'plenty' }))).toBe('have plenty')
    expect(haveSaid(thing({ stock_level: 'out' }))).toBe('have none')
    expect(haveSaid(thing({ stock_level: 'some', stock_amount: 2 }))).toBe('have about 2 kg')
  })

  it('says some without a figure nobody gave', () => {
    expect(haveSaid(thing({ stock_level: 'some' }))).toBe('have some')
  })
})

describe('wantedSaid', () => {
  it('agrees with the number in front of it', () => {
    expect(wantedSaid(1)).toBe('1 wants it')
    expect(wantedSaid(14)).toBe('14 want it')
  })
})

describe('placesSaid', () => {
  it('says how many have a place and how many are there each day', () => {
    const entries = [
      staying({ account_id: 'a-1' }),
      staying({ account_id: 'a-2', arrival_date: '2026-08-02' }),
    ]

    expect(placesSaid(entries, 42, ['2026-08-02', '2026-08-01', '2026-08-02'])).toBe(
      '2 have a place; 1 here on Saturday 1, 2 here on Sunday 2',
    )
  })

  it('says only the places when no sitting has a day', () => {
    expect(placesSaid([staying()], 42, [])).toBe('1 have a place')
  })
})

describe('cannotEat', () => {
  const NUTS = 'al-nuts'
  const GLUTEN = 'al-gluten'

  it('names whoever ticked one of the tags the thing carries', () => {
    const anna = eater({ account_id: 'a-1', name: 'Anna L', allergy_item_ids: [NUTS] })
    const bo = eater({ account_id: 'a-2', name: 'Bo K', allergy_item_ids: [GLUTEN] })

    expect(cannotEat([anna, bo], '2026-08-01', [NUTS]).who).toEqual([anna])
  })

  it('names somebody once when two of their ticks are on the same thing', () => {
    const anna = eater({ allergy_item_ids: [NUTS, GLUTEN] })

    expect(cannotEat([anna], '2026-08-01', [NUTS, GLUTEN]).who).toEqual([anna])
  })

  it('leaves out somebody whose stay misses the day', () => {
    const early = eater({ allergy_item_ids: [NUTS], departure_date: '2026-07-31' })
    const late = eater({ account_id: 'a-2', allergy_item_ids: [NUTS], arrival_date: '2026-08-02' })
    const there = eater({ account_id: 'a-3', allergy_item_ids: [NUTS], arrival_date: '2026-08-01' })

    expect(cannotEat([early, late, there], '2026-08-01', [NUTS]).who).toEqual([there])
  })

  it('counts a stay that misses the day when no day is asked about', () => {
    const early = eater({ allergy_item_ids: [NUTS], departure_date: '2026-07-31' })

    expect(cannotEat([early], null, [NUTS]).who).toEqual([early])
  })

  it('leaves out the waiting list', () => {
    const waiting = eater({ allergy_item_ids: [NUTS], waiting: true })

    expect(cannotEat([waiting], '2026-08-01', [NUTS]).who).toEqual([])
  })

  it('names nobody for a thing carrying no tag', () => {
    const anna = eater({ allergy_item_ids: [NUTS] })

    expect(cannotEat([anna], '2026-08-01', []).who).toEqual([])
  })

  it('counts somebody with only free text among the others', () => {
    const wrote = eater({ allergies_notes: 'red lentils make me ill' })

    expect(cannotEat([wrote], '2026-08-01', [NUTS])).toEqual({ who: [], others: 1 })
  })

  it('does not count somebody already named among the others', () => {
    const both = eater({ allergy_item_ids: [NUTS], allergies_notes: 'and red lentils' })

    expect(cannotEat([both], '2026-08-01', [NUTS])).toEqual({ who: [both], others: 0 })
  })

  it('does not count free text from somebody who is not there that day', () => {
    const away = eater({ allergies_notes: 'red lentils', arrival_date: '2026-08-02' })

    expect(cannotEat([away], '2026-08-01', [NUTS]).others).toBe(0)
  })

  it('does not count whitespace as having written something', () => {
    const blank = eater({ allergies_notes: '   ' })

    expect(cannotEat([blank], '2026-08-01', [NUTS]).others).toBe(0)
  })
})

describe('the key that makes two special buys one', () => {
  it('ignores case and surrounding space in both the name and the unit', () => {
    expect(specialKey({ name: ' Coriander, Fresh ', unit: ' Bunches ' })).toBe(
      specialKey({ name: 'coriander, fresh', unit: 'bunches' }),
    )
  })

  it('keeps the same name in two units apart', () => {
    expect(specialKey({ name: 'Saffron', unit: 'g' })).not.toBe(specialKey({ name: 'Saffron', unit: 'pcs' }))
  })
})

describe('a list kept in Grotti', () => {
  const kept = (over: Partial<ShoppingItem> = {}): ShoppingItem => ({
    id: 'g-1',
    name: 'Oatmeal',
    pantry_item_id: 'p-1',
    reasons: [],
    needed: [],
    to_buy: [],
    bought: [],
    enough: false,
    kept: false,
    ticked: null,
    ...over,
  })

  const ITEMS = [
    kept({
      to_buy: [{ amount: 1.5, unit: 'kg' }],
      reasons: [
        { kind: 'need', label: 'Sat 1 Dinner: Soup', amount: 2, unit: 'kg', by_name: null },
        { kind: 'added', label: null, amount: null, unit: 'pcs', by_name: 'Kim' },
      ],
    }),
    kept({ id: 'g-2', name: 'Rice', pantry_item_id: null, enough: true }),
    kept({ id: 'g-3', name: 'Salt', ticked: { by_name: 'Kim', at: '2026-08-01T10:00:00.000Z' } }),
    kept({ id: 'g-4', name: 'Saffron', pantry_item_id: null }),
  ]

  it('tells what to buy from what is at home and what is in the cart', () => {
    const sections = grottiSections(ITEMS)

    expect(names(sections.to_buy)).toEqual(['Oatmeal', 'Saffron'])
    expect(names(sections.at_home)).toEqual(['Rice'])
    expect(names(sections.in_cart)).toEqual(['Salt'])
  })

  it('keeps what is ticked in the cart, also when there is enough of it at home', () => {
    const [ticked] = [kept({ enough: true, ticked: { by_name: 'Kim', at: '2026-08-01T10:00:00.000Z' } })]

    expect(names(grottiSections([ticked]).in_cart)).toEqual(['Oatmeal'])
    expect(grottiSections([ticked]).at_home).toEqual([])
  })

  it('puts what somebody has a heart on first among what is at home, and otherwise keeps the order', () => {
    const because = (kind: 'added' | 'need', amount: number | null) => [
      { kind, label: null, amount, unit: 'kg', by_name: null },
    ]
    const at_home = [
      kept({ id: 'g-1', name: 'Barley', enough: true, reasons: because('need', 2) }),
      kept({ id: 'g-2', name: 'Candles', enough: true, reasons: because('added', null) }),
      kept({ id: 'g-3', name: 'Oat milk', enough: true, reasons: because('need', null) }),
      kept({
        id: 'g-4',
        name: 'Tea',
        enough: true,
        reasons: [...because('need', 1), ...because('need', null)],
      }),
    ]

    expect(names(grottiSections(at_home).at_home)).toEqual(['Oat milk', 'Tea', 'Barley', 'Candles'])
  })

  it('says why a thing is on it, with the amount where there is one', () => {
    const why = { amount: 2, unit: 'kg', label: null, by_name: 'Kim' }

    expect(reasonSaid({ ...why, kind: 'need', label: 'Sat 1 Dinner', by_name: null })).toBe(
      'Sat 1 Dinner 2 kg',
    )
    expect(reasonSaid({ ...why, kind: 'need', label: '14 want it', amount: null })).toBe('14 want it')
    expect(reasonSaid({ ...why, kind: 'added' })).toBe('2 kg added by Kim')
    expect(reasonSaid({ ...why, kind: 'added', amount: null, by_name: null })).toBe('added by somebody')
    expect(reasonSaid({ ...why, kind: 'total' })).toBe('2 kg in all, says Kim')
  })

  it('copies as text only what is still to buy', () => {
    expect(grottiListText(ITEMS, (item) => (item.pantry_item_id === null ? '' : 'Hallway bucket'))).toBe(
      '- Oatmeal · 1.5 kg · Sat 1 Dinner: Soup 2 kg · added by Kim · Hallway bucket\n- Saffron',
    )
  })
})
