import type { GrottiSource } from '@sage-burner/shared'

import { eq } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { GrottiMe } from './answers.ts'
import type { GrottiApi } from './api.ts'

import { grottiSetting, INSTALLATION_ID } from '../db/schema.ts'

export type GrottiSetting = typeof grottiSetting.$inferSelect

const NEEDED_RIGHTS: readonly string[] = ['lists:write', 'pantry:write', 'people:act']

export const hasNeededRights = ({ rights }: GrottiMe): boolean =>
  NEEDED_RIGHTS.every((right) => rights.includes(right))

export const grottiSettingFor = async (db: Database): Promise<GrottiSetting | undefined> => {
  const [row] = await db.select().from(grottiSetting).where(eq(grottiSetting.id, INSTALLATION_ID)).limit(1)

  return row
}

export const keepsPantry = (setting: GrottiSetting | undefined): boolean =>
  setting !== undefined && setting.moved_at !== null

export const showsPantry = async (db: Database): Promise<boolean> => keepsPantry(await grottiSettingFor(db))

export const troubleOf = (
  setting: Pick<GrottiSetting, 'trouble'> | undefined,
  has_answered: boolean,
): GrottiSetting['trouble'] => setting?.trouble ?? (has_answered ? null : 'unreachable')

export const grottiSource = (
  setting: GrottiSetting | undefined,
  has_answered: boolean,
): GrottiSource | null =>
  setting === undefined || setting.moved_at === null
    ? null
    : { address: setting.address, read_at: setting.read_at, trouble: troubleOf(setting, has_answered) }

export interface GrottiAtWork {
  api: GrottiApi
  household_id: string
}

export interface GrottiLink {
  working: () => Promise<GrottiAtWork | undefined>
  refresh: () => Promise<boolean>
}

export const noGrotti: GrottiLink = {
  working: async () => undefined,
  refresh: async () => true,
}
