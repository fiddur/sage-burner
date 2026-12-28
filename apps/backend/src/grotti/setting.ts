import type { GrottiSource } from '@sage-burner/shared'

import { eq } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { GrottiApi } from './api.ts'

import { grottiSetting, INSTALLATION_ID } from '../db/schema.ts'

export type GrottiSetting = typeof grottiSetting.$inferSelect

export const grottiSettingFor = async (db: Database): Promise<GrottiSetting | undefined> => {
  const [row] = await db.select().from(grottiSetting).where(eq(grottiSetting.id, INSTALLATION_ID)).limit(1)

  return row
}

export const keepsPantry = (setting: GrottiSetting | undefined): boolean =>
  setting !== undefined && setting.moved_at !== null

export const showsPantry = async (db: Database): Promise<boolean> => keepsPantry(await grottiSettingFor(db))

export const grottiSource = (setting: GrottiSetting | undefined): GrottiSource | null =>
  setting === undefined || setting.moved_at === null
    ? null
    : { address: setting.address, read_at: setting.read_at, trouble: setting.trouble }

export interface GrottiAtWork {
  api: GrottiApi
  household_id: string
}

export interface GrottiLink {
  working: () => Promise<GrottiAtWork | undefined>
  refresh: () => Promise<void>
}

export const noGrotti: GrottiLink = {
  working: async () => undefined,
  refresh: async () => undefined,
}
