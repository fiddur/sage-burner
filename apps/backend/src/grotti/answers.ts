import { z } from 'zod'

const MOST_SECONDS = 100_000_000

const AddressSchema = z.url().max(2000)
const IdSchema = z.string().min(1).max(100)
const NameSchema = z.string().max(200)
const TokenSchema = z.string().min(1).max(2000)

export const ServerSchema = z.object({
  issuer: AddressSchema,
  authorization_endpoint: AddressSchema,
  token_endpoint: AddressSchema,
  registration_endpoint: AddressSchema,
  revocation_endpoint: AddressSchema,
})

export const RegistrationSchema = z.object({ client_id: z.string().min(1).max(500) })

export const TokensSchema = z.object({
  access_token: TokenSchema,
  refresh_token: TokenSchema,
  expires_in: z.number().positive().max(MOST_SECONDS),
})

export const EndedSchema = z.object({ error: z.enum(['invalid_grant', 'invalid_client']) })

export const MeSchema = z.object({ name: NameSchema, rights: z.array(z.string().max(100)) })

export const ListsSchema = z.object({
  lists: z.array(
    z.object({
      id: IdSchema,
      name: NameSchema,
      household_id: IdSchema.nullable(),
      left: z.int(),
      ticked: z.int(),
    }),
  ),
})

export const HouseholdsSchema = z.object({
  households: z.array(z.object({ id: IdSchema, name: NameSchema })),
})

export type Server = z.output<typeof ServerSchema>
export type Tokens = z.output<typeof TokensSchema>
export type Me = z.output<typeof MeSchema>
export type Lists = z.output<typeof ListsSchema>
export type Households = z.output<typeof HouseholdsSchema>
