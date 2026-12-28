import { and, eq } from 'drizzle-orm'

import type { Database, Transaction } from '../db/index.ts'
import type { GrottiThing } from './answers.ts'
import type { Refusal } from './api.ts'
import type { GrottiAtWork } from './setting.ts'

import { grottiSetting, INSTALLATION_ID, pantryItem } from '../db/schema.ts'
import { applyPantryIn, applyThingsIn } from './copy.ts'
import { grottiSettingFor } from './setting.ts'

export interface GrottiWork {
  db: Database
  now: () => Date
  at: GrottiAtWork
}

type Synced = Refusal | { ok: true; has_to_move_again?: boolean }

const settingOf = (household_id: string) =>
  and(eq(grottiSetting.id, INSTALLATION_ID), eq(grottiSetting.household_id, household_id))

export const highestSeenIn = (tx: Transaction, { household_id }: GrottiAtWork): number | undefined =>
  tx
    .select({ highest_seen: grottiSetting.highest_seen })
    .from(grottiSetting)
    .where(settingOf(household_id))
    .get()?.highest_seen

export const saveSetting = (
  tx: Transaction,
  { household_id }: GrottiAtWork,
  fields: Partial<typeof grottiSetting.$inferInsert>,
): void => {
  tx.update(grottiSetting).set(fields).where(settingOf(household_id)).run()
}

const isGone = (refusal: Refusal): boolean =>
  refusal.why === 'refused' && (refusal.status === 404 || refusal.status === 410)

const readEverything = async ({ db, now, at }: GrottiWork): Promise<Synced> => {
  const pantry = await at.api.pantry(at.household_id)

  if (!pantry.ok) {
    if (isGone(pantry)) db.transaction((tx) => saveSetting(tx, at, { trouble: 'stopped' }))

    return pantry
  }

  return db.transaction((tx): Synced => {
    const highest_seen = highestSeenIn(tx, at)
    if (highest_seen === undefined) return { ok: true }

    const { seen } = pantry.value
    const wasRestoredFromBackup = seen < highest_seen
    if (wasRestoredFromBackup) {
      tx.update(pantryItem).set({ grotti_seq: 0 }).run()
      saveSetting(tx, at, { seen: 0, highest_seen: 0, moved_at: null })

      return { ok: true, has_to_move_again: true }
    }

    applyPantryIn(tx, pantry.value, now)
    saveSetting(tx, at, { seen, highest_seen: seen, read_at: now().toISOString() })

    return { ok: true }
  })
}

const HOUSEHOLD_CHANGES: readonly string[] = ['household', 'household_added', 'household_gone']

const readChanges = async (work: GrottiWork, after: number): Promise<Synced> => {
  const { db, now, at } = work
  const answer = await at.api.changes(after)
  if (!answer.ok) return answer

  const { changes, seen, more, start_over } = answer.value
  const ours = changes.filter((change) => change.household_id === at.household_id)
  const isStuck = more && seen <= after

  if (start_over || isStuck || ours.some(({ kind }) => HOUSEHOLD_CHANGES.includes(kind))) {
    return await readEverything(work)
  }

  const things = ours.flatMap(({ kind, thing }): GrottiThing[] =>
    kind === 'thing' && thing !== null ? [thing] : [],
  )

  db.transaction((tx) => {
    if (highestSeenIn(tx, at) === undefined) return

    applyThingsIn(tx, things, now)
    saveSetting(tx, at, { seen, highest_seen: seen, read_at: now().toISOString() })
  })

  return more ? await readChanges(work, seen) : { ok: true }
}

export const syncPantry = async (work: GrottiWork): Promise<Synced> => {
  const setting = await grottiSettingFor(work.db)
  if (setting === undefined || setting.household_id !== work.at.household_id) return { ok: true }

  return setting.seen === 0 ? await readEverything(work) : await readChanges(work, setting.seen)
}
