import { unitSaid } from '@sage-burner/shared'
import { z } from 'zod'

const quantity = z
  .object({ amount: z.number(), unit: z.string().nullable() })
  .transform(({ amount, unit }) => ({ amount, unit: unitSaid(unit) }))

const maybeQuantity = {
  amount: z.number().nullable(),
  unit: z.string().nullable().transform(unitSaid),
}

const author = z.object({ name: z.string() })

const done = z.object({ by: author, at: z.string() })
export type GrottiDone = z.output<typeof done>

const removal = done.extend({ did: z.string() })

const listedItem = z.object({
  id: z.string(),
  list_id: z.string(),
  name: z.string(),
  thing_id: z.string().nullable(),
  parts: z.array(
    z.object({
      kind: z.enum(['added', 'need', 'recipe', 'total']),
      by: author.nullable(),
      label: z.string().nullable(),
      ...maybeQuantity,
    }),
  ),
  total: z.array(quantity),
  to_buy: z.array(quantity),
  bought: z.array(z.object({ by: author, ...maybeQuantity })),
  enough: z.boolean(),
  ticks: z.array(z.object({ by: author, at: z.string() })),
  comments: z.array(z.unknown()).transform((all) => all.length),
  kept: z.unknown().transform((kept) => kept !== null && kept !== undefined),
  removed: z.unknown().transform((removed) => removed !== null && removed !== undefined),
  removals: z.array(removal),
  also_ids: z.array(z.string()),
})

export const itemAnswer = listedItem.transform(({ removals, ...item }) => {
  const isBoughtSince = ({ at }: GrottiDone) =>
    item.ticks.some((tick) => Date.parse(tick.at) > Date.parse(at))
  const waiting = removals.filter((one) => one.did !== 'put_away' || !isBoughtSince(one))

  return {
    ...item,
    kept: item.kept && waiting.length > 0,
    put_away: waiting.findLast(({ did }) => did === 'put_away'),
  }
})
export type GrottiItem = z.output<typeof itemAnswer>

export const stockAnswer = z.object({
  place_id: z.string().nullable(),
  level: z.enum(['plenty', 'some', 'out', 'not_counted']),
  amounts: z.array(quantity),
  counted_by: author.nullable(),
  counted_at: z.string().nullable(),
  added: z.array(done),
  used_up: done.nullable(),
  spot: z.string(),
})
export type GrottiStock = z.output<typeof stockAnswer>

export const thingAnswer = z.object({
  id: z.string(),
  household_id: z.string(),
  seq: z.number(),
  name: z.string(),
  other_names: z.array(z.string()),
  note: z.string(),
  stock: z.array(stockAnswer),
  also_ids: z.array(z.string()),
  removed: z.unknown().transform((removed) => removed !== null && removed !== undefined),
})
export type GrottiThing = z.output<typeof thingAnswer>

export const thingDetailAnswer = z.object({ thing: thingAnswer })

export const placeAnswer = z.object({ id: z.string(), name: z.string(), room: z.string() })
export type GrottiPlace = z.output<typeof placeAnswer>

export const householdAnswer = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(['runs', 'member']),
  places: z.array(placeAnswer),
})
export type GrottiHousehold = z.output<typeof householdAnswer>

export const householdsAnswer = z.object({
  households: z.array(householdAnswer.omit({ places: true })),
})

export const pantryAnswer = z.object({
  places: z.array(placeAnswer),
  things: z.array(thingAnswer),
  seen: z.number(),
})
export type GrottiPantry = z.output<typeof pantryAnswer>

const listAnswerSummary = z.object({ id: z.string(), name: z.string() })

export const listsAnswer = z.object({ lists: z.array(listAnswerSummary) })

export const listAnswer = z.object({
  list: listAnswerSummary,
  items: z.array(itemAnswer),
  seen: z.number(),
})
export type GrottiList = z.output<typeof listAnswer>

export const changesAnswer = z.object({
  changes: z.array(
    z.object({
      kind: z.string(),
      household_id: z.string().nullable(),
      thing: thingAnswer.nullable(),
    }),
  ),
  seen: z.number(),
  more: z.boolean(),
  start_over: z.boolean(),
})
export type GrottiChanges = z.output<typeof changesAnswer>

export const writtenAnswer = z.object({
  changes: z.array(z.object({ kind: z.string(), thing: thingAnswer.nullable() })),
})
export type GrottiWritten = z.output<typeof writtenAnswer>

export const meAnswer = z.object({ name: z.string(), rights: z.array(z.string()) })
export type GrottiMe = z.output<typeof meAnswer>

export const doneAnswer = z.unknown().transform(() => true as const)
