import type { PantryCount, PantryItem } from '@sage-burner/shared'

import { quantitiesSaid, summedIn } from '@sage-burner/shared'

import type { HeldCount } from '../db/schema.ts'
import type { GrottiStock } from './answers.ts'

export const heldCount = (
  { level, amounts, counted_by, counted_at }: GrottiStock,
  place_id: string | null,
): HeldCount =>
  level === 'not_counted'
    ? { place_id, level: null, amounts: [], by_name: null, at: null }
    : {
        place_id,
        level,
        amounts: level === 'some' ? amounts : [],
        by_name: counted_by?.name ?? null,
        at: counted_at,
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

export const countsSaid = (counts: readonly HeldCount[], unit: string): PantryCount[] =>
  counts.map(({ amounts, ...count }) => ({
    ...count,
    amount: amounts.length === 0 ? null : (summedIn(amounts, unit) ?? null),
    said: quantitiesSaid(amounts),
  }))
