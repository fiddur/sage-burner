import type { SQLWrapper } from 'drizzle-orm'

import { adminGrottiPage } from '@sage-burner/shared'
import { and, asc, eq, exists, gte, isNotNull, isNull, ne } from 'drizzle-orm'

import type { Database } from '../db/index.ts'
import type { Told } from '../push/notify.ts'

import { event, eventShopping, grottiList, grottiSetting } from '../db/schema.ts'
import { todayIso } from '../routes/events.ts'

export interface Telling {
  db: Database
  now: () => Date
  tell: (told: Told) => Promise<void>
}

const trouble = (body: string): Told => ({ category: 'grotti_trouble', body, link: adminGrottiPage() })

const STOPPED = trouble(
  'Sage Burner is no longer let in by Grotti, so the pantry and the shopping lists here are not kept up to date. Connect it again under ⚙️ → Grotti.',
)

const isGoneFor = (list: string, burns: readonly string[]): Told =>
  trouble(
    `The shopping list ${list} for ${burns.join(', ')} is gone in Grotti, or no longer shared with Sage Burner. Choose another under ⚙️ → Grotti.`,
  )

const burnsAheadWith = ({ db, now }: Telling, list_id: SQLWrapper | string) =>
  db
    .select({ name: event.name })
    .from(event)
    .innerJoin(eventShopping, eq(eventShopping.event_id, event.id))
    .where(and(eq(eventShopping.list_id, list_id), gte(event.end_date, todayIso(now))))
    .orderBy(asc(event.end_date), asc(event.start_date), asc(event.slug))

export const tellOfTrouble = async (telling: Telling): Promise<void> => {
  const { db, now, tell } = telling
  const told_at = now().toISOString()

  const stopped = await db
    .update(grottiSetting)
    .set({ trouble_told_at: told_at })
    .where(
      and(
        eq(grottiSetting.trouble, 'stopped'),
        isNull(grottiSetting.trouble_told_at),
        ne(grottiSetting.refresh_token, ''),
      ),
    )
    .returning({ id: grottiSetting.id })

  const gone = await db
    .update(grottiList)
    .set({ gone_told_at: told_at })
    .where(
      and(
        isNotNull(grottiList.gone_at),
        isNull(grottiList.gone_told_at),
        exists(burnsAheadWith(telling, grottiList.id)),
      ),
    )
    .returning({ id: grottiList.id, name: grottiList.name })

  await Promise.all([
    ...stopped.map(async () => await tell(STOPPED)),
    ...gone.map(async ({ id, name }) => {
      const burns = await burnsAheadWith(telling, id)
      await tell(
        isGoneFor(
          name,
          burns.map((burn) => burn.name),
        ),
      )
    }),
  ])
}
