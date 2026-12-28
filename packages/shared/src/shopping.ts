import type { StockLevel } from './enums.ts'
import type { Placeable } from './roster.ts'
import type { ShoppingItem, ShoppingReason } from './schemas/grotti.ts'

import { dayName } from './dates.ts'
import { withPlaces } from './roster.ts'
import { quantitiesSaid, quantitySaid } from './units.ts'

export interface Stay {
  arrival_date: string | null
  departure_date: string | null
}

export interface Staying extends Placeable, Stay {}

export interface Eater extends Stay {
  account_id: string
  name: string | null
  waiting: boolean
  allergy_item_ids: readonly string[]
  allergies_notes: string | null
}

export interface CannotEat {
  who: readonly Eater[]
  others: number
}

const byName = (one: string, other: string): number =>
  one.toLowerCase() < other.toLowerCase() ? -1 : one.toLowerCase() > other.toLowerCase() ? 1 : 0

export interface Hearted {
  name: string
  hearts: { count: number }
}

export const byWanted = (a: Hearted, b: Hearted): number =>
  a.hearts.count === b.hearts.count ? byName(a.name, b.name) : b.hearts.count - a.hearts.count

export const staysOver = (entry: Stay, date: string): boolean =>
  (entry.arrival_date === null || entry.arrival_date <= date) &&
  (entry.departure_date === null || entry.departure_date >= date)

export const headcountOn = (entries: readonly Staying[], cap: number, date: string): number =>
  withPlaces(entries, cap).filter((entry) => !entry.waiting && staysOver(entry, date)).length

const eating = (entry: Eater, date: string | null): boolean =>
  !entry.waiting && (date === null || staysOver(entry, date))

export const cannotEat = (
  entries: readonly Eater[],
  date: string | null,
  allergyIds: readonly string[],
): CannotEat => {
  const here = entries.filter((entry) => eating(entry, date))
  const tagged = (entry: Eater): boolean => entry.allergy_item_ids.some((id) => allergyIds.includes(id))

  return {
    who: here.filter(tagged),
    others: here.filter((entry) => !tagged(entry) && (entry.allergies_notes ?? '').trim() !== '').length,
  }
}

export const scaled = (amount: number, serves: number, heads: number): number => (amount * heads) / serves

const TENTHS = ['kg', 'l']

export const roundUp = (amount: number, unit: string): number => {
  const step = TENTHS.includes(unit.trim().toLowerCase()) ? 10 : 1
  const steps = Math.ceil(amount * step - 1e-9)

  return steps === 0 ? 0 : steps / step
}

export const wantedSaid = (count: number): string => `${count} want${count === 1 ? 's' : ''} it`

export const haveSaid = (item: {
  stock_level: StockLevel | null
  stock_amount: number | null
  unit: string
}): string => {
  if (item.stock_level === null) return 'not counted'
  if (item.stock_level === 'plenty') return 'have plenty'
  if (item.stock_level === 'out') return 'have none'

  return item.stock_amount === null ? 'have some' : `have about ${item.stock_amount} ${item.unit}`
}

export const placesSaid = (entries: readonly Staying[], cap: number, dates: readonly string[]): string => {
  const placed = withPlaces(entries, cap).filter((entry) => !entry.waiting).length
  const days = [...new Set(dates)]
    .sort()
    .map((date) => `${headcountOn(entries, cap, date)} here on ${dayName(date)}`)

  return [`${placed} have a place`, ...(days.length === 0 ? [] : [days.join(', ')])].join('; ')
}

export const specialKey = (written: { name: string; unit: string }): string =>
  `${written.name.trim().toLowerCase()} · ${written.unit.trim().toLowerCase()}`

export interface GrottiSections {
  to_buy: readonly ShoppingItem[]
  at_home: readonly ShoppingItem[]
  in_cart: readonly ShoppingItem[]
}

const isHearted = ({ reasons }: ShoppingItem): boolean =>
  reasons.some(({ kind, amount }) => kind === 'need' && amount === null)

export const grottiSections = (items: readonly ShoppingItem[]): GrottiSections => ({
  to_buy: items.filter((item) => item.ticked === null && !item.enough),
  at_home: items
    .filter((item) => item.ticked === null && item.enough)
    .sort((one, other) => Number(isHearted(other)) - Number(isHearted(one))),
  in_cart: items.filter((item) => item.ticked !== null),
})

const SOMEBODY = 'somebody'

export const reasonSaid = ({ kind, label, amount, unit, by_name }: ShoppingReason): string => {
  const much = amount === null ? '' : quantitySaid({ amount, unit })
  const parts = {
    added: [much, label ?? `added by ${by_name ?? SOMEBODY}`],
    need: [label ?? '', much],
    recipe: [label ?? '', much],
    total: [much, `in all, says ${by_name ?? SOMEBODY}`],
  } satisfies Record<ShoppingReason['kind'], string[]>

  return parts[kind].filter((part) => part !== '').join(' ')
}

export const reasonsSaid = (item: Pick<ShoppingItem, 'reasons'>): string =>
  item.reasons
    .map(reasonSaid)
    .filter((said) => said !== '')
    .join(' · ')

export const grottiListText = (
  items: readonly ShoppingItem[],
  whereOf: (item: ShoppingItem) => string,
): string =>
  grottiSections(items)
    .to_buy.map(
      (item) =>
        `- ${[item.name, quantitiesSaid(item.to_buy), reasonsSaid(item), whereOf(item)]
          .filter((part) => part !== '')
          .join(' · ')}`,
    )
    .join('\n')
