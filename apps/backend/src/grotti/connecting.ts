import { and, eq, gt, isNotNull, lt, or } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { GrottiTokens } from './oauth.ts'
import type { GrottiSetting } from './setting.ts'

import {
  eventShopping,
  grottiList,
  grottiSetting,
  grottiState,
  INSTALLATION_ID,
  pantryItem,
} from '../db/schema.ts'
import { newSecret } from './oauth.ts'

export const GROTTI_STATE_TTL_SECONDS = 600

type Started = typeof grottiState.$inferSelect

const oldest = (now: Date): string => new Date(now.getTime() - GROTTI_STATE_TTL_SECONDS * 1000).toISOString()

export const mintState = async (
  db: Database,
  now: Date,
  asked: Pick<Started, 'account_id' | 'address' | 'client_id' | 'redirect_uri'>,
): Promise<Started> => {
  const row = {
    ...asked,
    state: newSecret(),
    nonce: newSecret(),
    verifier: newSecret(),
    created_at: now.toISOString(),
  }

  await db.delete(grottiState).where(lt(grottiState.created_at, oldest(now)))
  await db.insert(grottiState).values(row)

  return row
}

export const spendState = async (db: Database, now: Date, state: string): Promise<Started | undefined> => {
  const [row] = await db
    .delete(grottiState)
    .where(and(eq(grottiState.state, state), gt(grottiState.created_at, oldest(now))))
    .returning()

  return row
}

export interface Connected {
  address: string
  client_id: string
  tokens: GrottiTokens
  account_id: string
  households: readonly { id: string; name: string }[]
}

const keptFrom = (
  before: GrottiSetting | undefined,
  { address, households }: Connected,
): Pick<GrottiSetting, 'household_id' | 'household_name' | 'moved_at'> | undefined => {
  const same =
    before?.address === address ? households.find(({ id }) => id === before.household_id) : undefined

  return before === undefined || same === undefined
    ? undefined
    : { household_id: same.id, household_name: same.name, moved_at: before.moved_at }
}

export const saveConnection = (
  db: Database,
  now: Date,
  before: GrottiSetting | undefined,
  made: Connected,
): void => {
  const kept = keptFrom(before, made)
  const only = made.households.length === 1 ? made.households[0] : undefined

  const row = {
    address: made.address,
    client_id: made.client_id,
    ...made.tokens,
    household_id: only?.id ?? null,
    household_name: only?.name ?? null,
    moved_at: null,
    ...kept,
    connected_by: made.account_id,
    connected_at: now.toISOString(),
    seen: 0,
    move_problem: null,
    read_at: kept === undefined ? null : (before?.read_at ?? null),
    trouble: null,
  }

  try {
    db.transaction((tx) => {
      if (kept === undefined) {
        tx.delete(grottiList).run()
        tx.update(pantryItem)
          .set({ need_more_list_id: null, need_more_item_id: null, grotti_seq: 0 })
          .where(
            or(
              gt(pantryItem.grotti_seq, 0),
              isNotNull(pantryItem.need_more_list_id),
              isNotNull(pantryItem.need_more_item_id),
            ),
          )
          .run()
      } else {
        tx.update(grottiList).set({ sent_hash: null, gone_at: null }).run()
      }

      tx.insert(grottiSetting)
        .values({ id: INSTALLATION_ID, ...row })
        .onConflictDoUpdate({ target: grottiSetting.id, set: row })
        .run()
    })
  } catch {
    throw new Error('the connection to Grotti could not be saved')
  }
}

export const forgetConnection = (db: Database): void => {
  db.transaction((tx) => {
    tx.delete(grottiSetting).run()
    tx.delete(grottiState).run()
    tx.delete(grottiList).run()
    tx.update(pantryItem)
      .set({ need_more_list_id: null, need_more_item_id: null })
      .where(or(isNotNull(pantryItem.need_more_list_id), isNotNull(pantryItem.need_more_item_id)))
      .run()
  })
}

export const tieList = (
  db: Database,
  event_id: string,
  list: { id: string; name: string } | undefined,
): void => {
  db.transaction((tx) => {
    if (list !== undefined) {
      tx.insert(grottiList)
        .values(list)
        .onConflictDoUpdate({ target: grottiList.id, set: { name: list.name, gone_at: null } })
        .run()
    }

    const tied = { list_id: list?.id ?? null }
    tx.insert(eventShopping)
      .values({ event_id, ...tied })
      .onConflictDoUpdate({ target: eventShopping.event_id, set: tied })
      .run()
  })
}
