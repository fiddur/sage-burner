export type MeasureKind = 'count' | 'volume' | 'weight'

interface KnownUnit {
  said: string
  kind: MeasureKind
  size: number
  names: readonly string[]
}

const known = (said: string, kind: MeasureKind, size: number, names: readonly string[] = []): KnownUnit => ({
  said,
  kind,
  size,
  names,
})

const units: readonly KnownUnit[] = [
  known('ml', 'volume', 1, ['krm', 'kryddmått', 'milliliter', 'millilitre', 'milliliters', 'millilitres']),
  known('tsp', 'volume', 5, ['tsk', 'tesked', 'teskedar', 'teaspoon', 'teaspoons']),
  known('tbsp', 'volume', 15, ['msk', 'matsked', 'matskedar', 'tbs', 'tablespoon', 'tablespoons']),
  known('cl', 'volume', 10, ['centiliter', 'centilitre', 'centiliters', 'centilitres']),
  known('dl', 'volume', 100, ['deciliter', 'decilitre', 'deciliters', 'decilitres']),
  known('l', 'volume', 1000, ['liter', 'litre', 'liters', 'litres']),
  known('fl oz', 'volume', 29.57, ['floz', 'fluid ounce', 'fluid ounces']),
  known('cup', 'volume', 236.6, ['cups']),
  known('g', 'weight', 1, ['gram', 'grams', 'gr']),
  known('oz', 'weight', 28.35, ['ounce', 'ounces']),
  known('hg', 'weight', 100, ['hekto']),
  known('lb', 'weight', 453.6, ['lbs', 'pound', 'pounds']),
  known('kg', 'weight', 1000, ['kilo', 'kilos', 'kilogram', 'kilograms']),
  known('pcs', 'count', 1, ['st', 'pc', 'piece', 'pieces', 'styck', 'stycken']),
  known('pkt', 'count', 1, [
    'packet',
    'packets',
    'paket',
    'pack',
    'packs',
    'förp',
    'frp',
    'förpackning',
    'förpackningar',
  ]),
  known('can', 'count', 1, ['cans', 'tin', 'tins', 'burk', 'burkar']),
  known('bottle', 'count', 1, ['bottles', 'flaska', 'flaskor']),
  known('bag', 'count', 1, ['bags', 'påse', 'påsar']),
  known('box', 'count', 1, ['boxes', 'ask', 'askar']),
  known('tube', 'count', 1, ['tubes', 'tub', 'tuber']),
  known('roll', 'count', 1, ['rolls', 'rulle', 'rullar']),
  known('pot', 'count', 1, ['pots', 'kruka', 'krukor']),
  known('pair', 'count', 1, ['pairs', 'par']),
  known('bunch', 'count', 1, ['bunches', 'knippe', 'knippen', 'knippa', 'knippor']),
  known('clove', 'count', 1, ['cloves', 'klyfta', 'klyftor']),
  known('slice', 'count', 1, ['slices', 'skiva', 'skivor']),
  known('pinch', 'count', 1, ['pinches', 'nypa', 'nypor']),
  known('batch', 'count', 1, ['batches', 'sats', 'satser']),
  known('serving', 'count', 1, ['servings', 'portion', 'portioner']),
]

const byName = new Map(
  units.flatMap((unit) => [unit.said, ...unit.names].map((name) => [name, unit] as const)),
)

const plain = (unit: string): string => unit.normalize('NFC').replaceAll('.', '').trim().toLowerCase()

const PIECES = 'pcs'

export const unitSaid = (unit: string | null): string => {
  if (unit === null || unit.trim() === '') return PIECES

  return byName.get(plain(unit))?.said ?? unit.trim()
}

export interface Quantity {
  amount: number
  unit: string
}

const tidy = (amount: number): number => Number(amount.toFixed(6))

export const converted = ({ amount, unit }: Quantity, to: string): number | undefined => {
  const [from, into] = [byName.get(plain(unit)), byName.get(plain(to))]

  if (from === undefined || into === undefined) return plain(unit) === plain(to) ? amount : undefined
  if (from.said === into.said) return amount
  if (from.kind === 'count' || from.kind !== into.kind) return undefined

  return tidy((amount * from.size) / into.size)
}

export const summedIn = (quantities: readonly Quantity[], unit: string): number | undefined => {
  const amounts = quantities.map((one) => converted(one, unit))
  const sum = amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0)

  return amounts.includes(undefined) ? undefined : tidy(sum)
}

export const quantitySaid = ({ amount, unit }: Quantity): string =>
  `${Number(amount.toFixed(amount < 10 ? 2 : 1))} ${unit}`

export const quantitiesSaid = (quantities: readonly Quantity[]): string =>
  quantities.map(quantitySaid).join(' + ')
