import type { PantryCount, PantryItem } from '@sage-burner/shared'

import { quantitiesSaid, summedIn } from '@sage-burner/shared'

import type { HeldCount } from '../db/schema.ts'
import type { GrottiDone, GrottiStock } from './answers.ts'

export const lastDone = ({ counted_by, counted_at, added, used_up }: GrottiStock): GrottiDone | undefined =>
  [
    ...(counted_by === null || counted_at === null ? [] : [{ by: counted_by, at: counted_at }]),
    ...added,
    ...(used_up === null ? [] : [used_up]),
  ]
    .toSorted((one, other) => Date.parse(one.at) - Date.parse(other.at))
    .at(-1)

export const heldCount = (stock: GrottiStock, place_id: string | null): HeldCount => {
  const { level, amounts } = stock
  if (level === 'not_counted') return { place_id, level: null, amounts: [], by_name: null, at: null }

  const last = lastDone(stock)

  return {
    place_id,
    level,
    amounts: level === 'some' ? amounts : [],
    by_name: last?.by.name ?? null,
    at: last?.at ?? null,
  }
}

export type Totals = Pick<PantryItem, 'counted_at' | 'stock_amount' | 'stock_level'> & {
  counted_by: null
  counted_by_said: string | null
}

const NOT_COUNTED: Totals = {
  stock_level: null,
  stock_amount: null,
  counted_by: null,
  counted_by_said: null,
  counted_at: null,
}

const levelOf = (counts: readonly HeldCount[]): Totals['stock_level'] => {
  if (counts.some(({ level }) => level === 'plenty')) return 'plenty'
  if (counts.some(({ level }) => level === 'some')) return 'some'

  return counts.length > 0 && counts.every(({ level }) => level === 'out') ? 'out' : null
}

const amountOf = (counts: readonly HeldCount[], unit: string): number | null => {
  const some = counts.filter(({ level }) => level === 'some')

  return some.some(({ amounts }) => amounts.length === 0)
    ? null
    : (summedIn(
        some.flatMap(({ amounts }) => amounts),
        unit,
      ) ?? null)
}

const madeAt = ({ at }: HeldCount): number => (at === null ? 0 : Date.parse(at))

export const totalsOf = (counts: readonly HeldCount[], unit: string): Totals => {
  const stock_level = levelOf(counts)
  if (stock_level === null) return NOT_COUNTED

  const last = counts
    .filter(({ level }) => level !== null)
    .toSorted((one, other) => madeAt(one) - madeAt(other))
    .at(-1)

  return {
    stock_level,
    stock_amount: stock_level === 'some' ? amountOf(counts, unit) : null,
    counted_by: null,
    counted_by_said: last?.by_name ?? null,
    counted_at: last?.at ?? null,
  }
}

const isNowhere = ({ place_id, level }: HeldCount): boolean =>
  place_id === null && (level === 'out' || level === null)

export const countsSaid = (counts: readonly HeldCount[], unit: string): PantryCount[] =>
  counts
    .filter((count) => counts.length === 1 || !isNowhere(count))
    .map(({ amounts, ...count }) => ({
      ...count,
      amount: amounts.length === 0 ? null : (summedIn(amounts, unit) ?? null),
      said: quantitiesSaid(amounts),
    }))
