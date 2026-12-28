import { randomUUID } from 'node:crypto'

import type { Database } from '../db/index.ts'

import {
  account,
  attendance,
  event,
  eventShopping,
  grottiList,
  grottiSetting,
  INSTALLATION_ID,
  meal,
  mealIngredient,
  pantryHeart,
  pantryItem,
} from '../db/schema.ts'
import { GROTTI_ADDRESS } from './http.testing.ts'

const MADE = '2026-01-01T00:00:00.000Z'

export const givens = (db: Database) => {
  const connection = async (over: Partial<typeof grottiSetting.$inferInsert> = {}) => {
    await db.insert(grottiSetting).values({
      id: INSTALLATION_ID,
      address: GROTTI_ADDRESS,
      client_id: 'app_0',
      redirect_uri: 'https://burn.example/api/admin/grotti/callback',
      connection_id: 'first',
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_at: '2036-01-01T00:00:00.000Z',
      household_id: 'house',
      household_name: 'The house',
      connected_at: MADE,
      moved_at: MADE,
      seen: 1,
      ...over,
    })
  }

  const burn = async (over: Partial<typeof event.$inferInsert> = {}) => {
    const id = randomUUID()
    await db.insert(event).values({
      id,
      name: 'Autumn burn',
      slug: `burn-${id}`,
      start_date: '2026-09-17',
      end_date: '2026-09-20',
      member_cap: 42,
      created_at: MADE,
      ...over,
    })

    return over.id ?? id
  }

  const person = async (name: string | null = 'Kim') => {
    const id = randomUUID()
    await db.insert(account).values({ id, email: `${id}@example.org`, name, created_at: MADE })

    return id
  }

  const stay = async (event_id: string, over: Partial<typeof attendance.$inferInsert> = {}) => {
    const id = randomUUID()
    await db.insert(attendance).values({ id, event_id, account_id: await person(), joined_at: MADE, ...over })

    return id
  }

  const tied = async (event_id: string, list_id: string, buying_for: number | null = null) => {
    await db.insert(grottiList).values({ id: list_id, name: 'Food' }).onConflictDoNothing()
    await db
      .insert(eventShopping)
      .values({ event_id, list_id, buying_for })
      .onConflictDoUpdate({ target: eventShopping.event_id, set: { list_id, buying_for } })
  }

  const sitting = async (event_id: string, over: Partial<typeof meal.$inferInsert> = {}) => {
    const id = randomUUID()
    await db.insert(meal).values({
      id,
      event_id,
      date: '2026-09-18',
      at: '18:00',
      label: 'Dinner',
      kind: 'meal',
      food_idea: 'Dal',
      serves: 1,
      ...over,
    })

    return id
  }

  const thing = async (name: string, over: Partial<typeof pantryItem.$inferInsert> = {}) => {
    const id = randomUUID()
    await db.insert(pantryItem).values({ id, kind: 'staple', name, unit: 'kg', created_at: MADE, ...over })

    return id
  }

  const line = async (meal_id: string, over: Partial<typeof mealIngredient.$inferInsert> = {}) => {
    const id = randomUUID()
    const written = over.pantry_item_id === undefined ? { name: 'Saffron', unit: 'g' } : {}
    await db.insert(mealIngredient).values({ id, meal_id, amount: 1, created_at: MADE, ...written, ...over })

    return id
  }

  const heart = async (attendance_id: string, item_id: string) => {
    await db.insert(pantryHeart).values({ attendance_id, item_id })
  }

  return { connection, burn, person, stay, tied, sitting, thing, line, heart }
}
