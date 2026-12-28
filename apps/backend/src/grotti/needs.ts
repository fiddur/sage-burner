import type { Staying } from '@sage-burner/shared'

import { dayName, headcountOn, MOST_IN_GROTTI, scaled, wantedSaid } from '@sage-burner/shared'
import { and, asc, count, eq, gt, gte, inArray, isNull, or, sql } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { Need } from './api.ts'

import {
  attendance,
  event,
  eventShopping,
  meal,
  mealIngredient,
  pantryHeart,
  pantryItem,
  pantryPurchase,
} from '../db/schema.ts'

const MOST_TEXT = 200

const MOST_NEEDS = 2000

const burnsOn = (db: Database, list_id: string, today: string) =>
  db
    .select({
      id: event.id,
      name: event.name,
      member_cap: event.member_cap,
      buying_for: eventShopping.buying_for,
    })
    .from(eventShopping)
    .innerJoin(event, eq(event.id, eventShopping.event_id))
    .where(and(eq(eventShopping.list_id, list_id), gte(event.end_date, today)))
    .orderBy(asc(event.end_date), asc(event.id))

type Burn = Awaited<ReturnType<typeof burnsOn>>[number]

const linesLeft = (db: Database, burns: readonly string[], today: string) =>
  db
    .select({
      id: mealIngredient.id,
      written_name: mealIngredient.name,
      written_unit: mealIngredient.unit,
      amount: mealIngredient.amount,
      pantry_name: pantryItem.name,
      pantry_unit: pantryItem.unit,
      thing_id: pantryItem.grotti_thing_id,
      meal_id: meal.id,
      event_id: meal.event_id,
      date: meal.date,
      label: meal.label,
      food_idea: meal.food_idea,
      serves: meal.serves,
    })
    .from(mealIngredient)
    .innerJoin(meal, eq(meal.id, mealIngredient.meal_id))
    .leftJoin(pantryItem, eq(pantryItem.id, mealIngredient.pantry_item_id))
    .leftJoin(
      pantryPurchase,
      and(
        eq(pantryPurchase.item_id, mealIngredient.pantry_item_id),
        eq(pantryPurchase.event_id, meal.event_id),
      ),
    )
    .where(
      and(
        inArray(meal.event_id, [...burns]),
        gte(meal.date, today),
        isNull(mealIngredient.bought_at),
        or(isNull(pantryPurchase.item_id), gt(mealIngredient.created_at, pantryPurchase.bought_at)),
      ),
    )
    .orderBy(
      asc(meal.date),
      asc(meal.at),
      asc(meal.label),
      asc(meal.id),
      asc(mealIngredient.created_at),
      asc(mealIngredient.id),
    )

type Line = Awaited<ReturnType<typeof linesLeft>>[number]

const staysAt = (db: Database, burns: readonly string[]) =>
  db
    .select({
      event_id: attendance.event_id,
      account_id: attendance.account_id,
      joined_at: attendance.joined_at,
      arrival_date: attendance.arrival_date,
      departure_date: attendance.departure_date,
      payment_status: attendance.payment_status,
    })
    .from(attendance)
    .where(inArray(attendance.event_id, [...burns]))

const wantedAt = (db: Database, burns: readonly string[]) =>
  db
    .select({
      event_id: attendance.event_id,
      item_id: pantryItem.id,
      name: pantryItem.name,
      thing_id: pantryItem.grotti_thing_id,
      hearts: count(),
    })
    .from(pantryHeart)
    .innerJoin(attendance, eq(attendance.id, pantryHeart.attendance_id))
    .innerJoin(pantryItem, eq(pantryItem.id, pantryHeart.item_id))
    .leftJoin(
      pantryPurchase,
      and(eq(pantryPurchase.item_id, pantryItem.id), eq(pantryPurchase.event_id, attendance.event_id)),
    )
    .where(
      and(
        inArray(attendance.event_id, [...burns]),
        isNull(pantryItem.withdrawn_at),
        isNull(pantryPurchase.item_id),
      ),
    )
    .groupBy(attendance.event_id, pantryItem.id)
    .orderBy(sql`lower(trim(${pantryItem.name}))`, asc(pantryItem.id))

type Wanted = Awaited<ReturnType<typeof wantedAt>>[number]

const cut = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim().slice(0, MOST_TEXT).toWellFormed().trim()

export const mealSaid = ({ date, label, food_idea }: Pick<Line, 'date' | 'food_idea' | 'label'>): string => {
  const sitting = `${dayName(date, 'short')} ${label}`

  return cut(food_idea.trim() === '' ? sitting : `${sitting}: ${food_idea}`)
}

const linked = (thing_id: string | null) => (thing_id === null ? {} : { thing_id })

const LEAST = 0.001

const rounded = (amount: number): number =>
  amount === 0 ? 0 : Math.min(Math.max(Number(amount.toFixed(3)), LEAST), MOST_IN_GROTTI)

const needOf = (line: Line, headsOn: (date: string) => number): Need | undefined => {
  const amount =
    line.amount === null ? undefined : rounded(scaled(line.amount, line.serves, headsOn(line.date)))
  if (amount === 0) return undefined

  return {
    key: `meal/${line.meal_id}/${line.id}`,
    name: cut(line.pantry_name ?? line.written_name ?? ''),
    ...linked(line.thing_id),
    ...(amount === undefined ? {} : { amount, unit: line.pantry_unit ?? line.written_unit ?? '' }),
    label: mealSaid(line),
  }
}

const heartNeed = ({ event_id, item_id, name, thing_id, hearts }: Wanted, at: string): Need => ({
  key: `burn/${event_id}/heart/${item_id}`,
  name: cut(name),
  ...linked(thing_id),
  label: cut(`${at}${wantedSaid(hearts)}`),
})

const headsAt = ({ member_cap, buying_for }: Burn, entries: readonly Staying[]) => {
  const known = new Map<string, number>()

  return (date: string): number => {
    const heads = known.get(date) ?? buying_for ?? headcountOn(entries, member_cap, date)
    known.set(date, heads)

    return heads
  }
}

export const needsFor = async (db: Database, today: string, list_id: string): Promise<Need[]> => {
  const burns = await burnsOn(db, list_id, today)
  if (burns.length === 0) return []

  const ids = burns.map(({ id }) => id)
  const [lines, stays, wanted] = await Promise.all([
    linesLeft(db, ids, today),
    staysAt(db, ids),
    wantedAt(db, ids),
  ])

  const needs = burns.flatMap((burn) => {
    const headsOn = headsAt(
      burn,
      stays.filter(({ event_id }) => event_id === burn.id),
    )

    const at = burns.length === 1 ? '' : `${burn.name}: `

    return [
      ...lines.filter(({ event_id }) => event_id === burn.id).flatMap((line) => needOf(line, headsOn) ?? []),
      ...wanted.filter(({ event_id }) => event_id === burn.id).map((one) => heartNeed(one, at)),
    ]
  })

  return needs.slice(0, MOST_NEEDS)
}
