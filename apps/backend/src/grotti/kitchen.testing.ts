import { asc, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'

import type { GrottiPantry, GrottiStock, GrottiThing } from './answers.ts'
import type { GrottiWork } from './sync.ts'

import { createDb, runMigrations } from '../db/index.ts'
import {
  account,
  allergyItem,
  attendance,
  event,
  grottiSetting,
  INSTALLATION_ID,
  meal,
  mealIngredient,
  pantryHeart,
  pantryItem,
  pantryItemAllergy,
  pantryItemPlace,
  pantryPlace,
  pantryPurchase,
} from '../db/schema.ts'

export const NOW = '2026-09-18T10:00:00.000Z'
export const BURN = 'b0000000-0000-4000-8000-000000000001'

export const now = () => new Date(NOW)

export const stockOf = (over: Partial<GrottiStock> = {}): GrottiStock => ({
  place_id: null,
  level: 'some',
  amounts: [],
  counted_by: { name: 'Kim' },
  counted_at: '2026-09-10T10:00:00.000Z',
  added: [],
  used_up: null,
  spot: '',
  ...over,
})

export const thingOf = (over: Partial<GrottiThing> = {}): GrottiThing => ({
  id: 'thing-1',
  household_id: 'house',
  seq: 1,
  name: 'Rice',
  other_names: [],
  note: '',
  stock: [],
  also_ids: [],
  removed: false,
  ...over,
})

export const pantryOf = (over: Partial<GrottiPantry> = {}): GrottiPantry => ({
  places: [],
  things: [],
  seen: 100,
  ...over,
})

export const openKitchen = () => {
  const handle = createDb({ url: ':memory:' })
  runMigrations(handle)
  const { db } = handle
  for (const table of [pantryItemPlace, pantryItemAllergy, pantryItem, pantryPlace]) db.delete(table).run()
  db.insert(event)
    .values({
      id: BURN,
      name: 'Summer',
      slug: 'summer',
      start_date: '2026-10-01',
      end_date: '2026-10-03',
      member_cap: 20,
      created_at: NOW,
    })
    .run()

  const item = (name: string, over: Partial<typeof pantryItem.$inferInsert> = {}) =>
    db
      .insert(pantryItem)
      .values({ id: randomUUID(), kind: 'staple', name, unit: 'kg', created_at: NOW, ...over })
      .returning()
      .get()

  const itemNow = (id: string) => {
    const found = db.select().from(pantryItem).where(eq(pantryItem.id, id)).get()
    if (found === undefined) throw new Error(`no item ${id}`)

    return found
  }

  const room = (name: string, over: Partial<typeof pantryPlace.$inferInsert> = {}) =>
    db
      .insert(pantryPlace)
      .values({ id: randomUUID(), name, order: db.select().from(pantryPlace).all().length, ...over })
      .returning()
      .get()

  const put = (item_id: string, place_id: string, spot = '') =>
    db.insert(pantryItemPlace).values({ item_id, place_id, spot }).run()

  const person = (name: string) => {
    const id = randomUUID()
    db.insert(account)
      .values({ id, email: `${id}@example.org`, name, password_hash: null, created_at: NOW })
      .run()

    return id
  }

  const coming = (name: string) => {
    const id = randomUUID()
    db.insert(attendance)
      .values({ id, event_id: BURN, account_id: person(name), joined_at: NOW })
      .run()

    return id
  }

  const meals = randomUUID()
  db.insert(meal)
    .values({ id: meals, event_id: BURN, label: 'Dinner', kind: 'meal', date: '2026-10-02', at: '18:00' })
    .run()

  const ingredient = (pantry_item_id: string, amount: number | null) => {
    const id = randomUUID()
    db.insert(mealIngredient).values({ id, meal_id: meals, pantry_item_id, amount, created_at: NOW }).run()

    return () => {
      const {
        pantry_item_id: item_id,
        name,
        unit,
        amount: now_amount,
      } = db.select().from(mealIngredient).where(eq(mealIngredient.id, id)).get() ?? {}

      return { item_id, name, unit, amount: now_amount }
    }
  }

  return {
    handle,
    db,
    item,
    itemNow,
    itemNamed: (name: string) => db.select().from(pantryItem).where(eq(pantryItem.name, name)).all(),
    items: () => db.select().from(pantryItem).orderBy(asc(pantryItem.name)).all(),
    room,
    rooms: () => db.select().from(pantryPlace).orderBy(asc(pantryPlace.order)).all(),
    put,
    placesOf: (id: string) =>
      db
        .select({ name: pantryPlace.name, spot: pantryItemPlace.spot })
        .from(pantryItemPlace)
        .innerJoin(pantryPlace, eq(pantryPlace.id, pantryItemPlace.place_id))
        .where(eq(pantryItemPlace.item_id, id))
        .orderBy(asc(pantryPlace.order))
        .all(),
    person,
    ingredient,
    heart: (item_id: string, attendance_id = coming('Bo')) => {
      db.insert(pantryHeart).values({ item_id, attendance_id }).run()

      return attendance_id
    },
    hearts: (item_id: string) =>
      db.select().from(pantryHeart).where(eq(pantryHeart.item_id, item_id)).all().length,
    tag: (item_id: string, label: string) => {
      const id =
        db.select().from(allergyItem).where(eq(allergyItem.label, label)).get()?.id ??
        db.insert(allergyItem).values({ id: randomUUID(), label, order: 90 }).returning().get().id
      db.insert(pantryItemAllergy).values({ item_id, allergy_item_id: id }).run()
    },
    tags: (item_id: string) =>
      db
        .select({ label: allergyItem.label })
        .from(pantryItemAllergy)
        .innerJoin(allergyItem, eq(allergyItem.id, pantryItemAllergy.allergy_item_id))
        .where(eq(pantryItemAllergy.item_id, item_id))
        .orderBy(asc(allergyItem.label))
        .all()
        .map(({ label }) => label),
    bought: (item_id: string) =>
      db.insert(pantryPurchase).values({ item_id, event_id: BURN, bought_at: NOW }).run(),
    purchases: (item_id: string) =>
      db.select().from(pantryPurchase).where(eq(pantryPurchase.item_id, item_id)).all().length,
    connect: (over: Partial<typeof grottiSetting.$inferInsert> = {}) =>
      db
        .insert(grottiSetting)
        .values({
          id: INSTALLATION_ID,
          address: 'https://grotti.example',
          client_id: 'client',
          redirect_uri: 'https://burn.example/api/admin/grotti/callback',
          connection_id: 'first',
          access_token: 'access',
          refresh_token: 'refresh',
          expires_at: NOW,
          household_id: 'house',
          connected_at: NOW,
          ...over,
        })
        .run(),
    setting: () => {
      const found = db.select().from(grottiSetting).get()
      if (found === undefined) throw new Error('not connected')

      return found
    },
    work: (at: GrottiWork['at']): GrottiWork => ({ db, now, at }),
  }
}

export type Kitchen = ReturnType<typeof openKitchen>
