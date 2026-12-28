import { z } from 'zod'

import { grottiMerges, grottiStates, grottiTroubles, shoppingReasonKinds } from '../enums.ts'
import {
  MAX_GROTTI_ADDRESS,
  MAX_GROTTI_UNIT,
  MAX_OPTION_LABEL,
  MOST_BUYING_FOR,
  MOST_IN_GROTTI,
} from '../limits.ts'
import { dateTimeSchema, idSchema, nonEmptyText } from './common.ts'
import { grottiSourceSchema } from './pantry.ts'

export const grottiIdSchema = z.string().regex(/^[\w-]{1,60}$/u)

const quantitySchema = z.object({ amount: z.number(), unit: z.string() })

const namedSchema = z.object({ id: grottiIdSchema, name: z.string() })
export type GrottiNamed = z.infer<typeof namedSchema>

export const grottiConnectSchema = z.object({ address: z.string().min(1).max(MAX_GROTTI_ADDRESS) }).strict()
export type GrottiConnect = z.infer<typeof grottiConnectSchema>

export const grottiAuthorizeResponseSchema = z.object({ authorize_url: z.url() })
export type GrottiAuthorizeResponse = z.infer<typeof grottiAuthorizeResponseSchema>

export const grottiHouseholdChoiceSchema = z
  .object({ household_id: grottiIdSchema, on_both: z.enum(grottiMerges) })
  .strict()
export type GrottiHouseholdChoice = z.infer<typeof grottiHouseholdChoiceSchema>

export const burnShoppingListSchema = z.union([
  z.object({ list_id: grottiIdSchema.nullable() }).strict(),
  z.object({ name: nonEmptyText(MAX_OPTION_LABEL) }).strict(),
])
export type BurnShoppingList = z.infer<typeof burnShoppingListSchema>

export const grottiMoveSchema = z.object({
  done: z.int().min(0),
  total: z.int().min(0),
  running: z.boolean(),
  problem: z.string().nullable(),
})
export type GrottiMove = z.infer<typeof grottiMoveSchema>

export const grottiConnectionSchema = grottiSourceSchema.extend({
  state: z.enum(grottiStates),
  household: namedSchema.nullable(),
  households: z.array(namedSchema),
  connected_by_name: z.string().nullable(),
  connected_at: dateTimeSchema,
  move: grottiMoveSchema,
})
export type GrottiConnection = z.infer<typeof grottiConnectionSchema>

export const grottiBurnSchema = z.object({
  event_id: idSchema,
  name: z.string(),
  list: namedSchema.extend({ gone: z.boolean(), refused: z.boolean() }).nullable(),
})
export type GrottiBurn = z.infer<typeof grottiBurnSchema>

export const grottiResponseSchema = z.object({
  connection: grottiConnectionSchema.nullable(),
  lists: z.array(namedSchema),
  burns: z.array(grottiBurnSchema),
})
export type GrottiResponse = z.infer<typeof grottiResponseSchema>

export const grottiDisconnectResponseSchema = z.object({ has_ended: z.boolean() })
export type GrottiDisconnectResponse = z.infer<typeof grottiDisconnectResponseSchema>

export const shoppingReasonSchema = z.object({
  kind: z.enum(shoppingReasonKinds),
  label: z.string().nullable(),
  amount: z.number().nullable(),
  unit: z.string(),
  by_name: z.string().nullable(),
})
export type ShoppingReason = z.infer<typeof shoppingReasonSchema>

const doneSchema = z.object({ by_name: z.string(), at: dateTimeSchema })

export const shoppingItemSchema = z.object({
  id: grottiIdSchema,
  name: z.string(),
  pantry_item_id: idSchema.nullable(),
  reasons: z.array(shoppingReasonSchema),
  needed: z.array(quantitySchema),
  to_buy: z.array(quantitySchema),
  bought: z.array(z.object({ amount: z.number().nullable(), unit: z.string(), by_name: z.string() })),
  enough: z.boolean(),
  kept: z.boolean(),
  put_away: doneSchema.optional(),
  ticked: doneSchema.nullable(),
})
export type ShoppingItem = z.infer<typeof shoppingItemSchema>

const seenSchema = z.int().min(0)

export const shoppingListSchema = z.object({
  name: z.string(),
  url: z.url(),
  read_at: dateTimeSchema.nullable(),
  trouble: z.enum(grottiTroubles).nullable(),
  gone: z.boolean(),
  seen: seenSchema,
  items: z.array(shoppingItemSchema),
  ticked_before: z.array(z.string()),
})
export type ShoppingList = z.infer<typeof shoppingListSchema>

export const shoppingListResponseSchema = z.object({
  list: shoppingListSchema.nullable(),
  buying_for: z.int().min(1).nullable(),
})
export type ShoppingListResponse = z.infer<typeof shoppingListResponseSchema>

export const buyingForSchema = z
  .object({ buying_for: z.int().min(1).max(MOST_BUYING_FOR).nullable() })
  .strict()
export type BuyingFor = z.infer<typeof buyingForSchema>

export const shoppingTickSchema = z.object({ seen: seenSchema }).strict()
export type ShoppingTick = z.infer<typeof shoppingTickSchema>

export const shoppingClearSchema = z
  .object({ item_ids: z.array(grottiIdSchema).min(1).max(1000), seen: seenSchema })
  .strict()
export type ShoppingClear = z.infer<typeof shoppingClearSchema>

export const thingPutAwaySchema = z
  .object({
    item_id: grottiIdSchema,
    place_id: idSchema.nullable(),
    amount: z.number().nonnegative().max(MOST_IN_GROTTI).nullable(),
    unit: nonEmptyText(MAX_GROTTI_UNIT),
  })
  .strict()
export type ThingPutAway = z.infer<typeof thingPutAwaySchema>

export const shoppingPutAwaySchema = z
  .object({ items: z.array(thingPutAwaySchema).min(1).max(1000), seen: seenSchema })
  .strict()
export type ShoppingPutAway = z.infer<typeof shoppingPutAwaySchema>

export const shoppingPutAwayResponseSchema = z.object({ gone: z.array(grottiIdSchema) })
export type ShoppingPutAwayResponse = z.infer<typeof shoppingPutAwayResponseSchema>
