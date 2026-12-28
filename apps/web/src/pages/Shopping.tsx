import type { EventPantryItem, Meal, MemberRosterEntry, PantryPlace, ShoppingList } from '@sage-burner/shared'

import { adminGrottiPage, MOST_BUYING_FOR, placesSaid } from '@sage-burner/shared'
import { useState } from 'preact/hooks'

import type { ApiClient } from '../api/client.ts'

import { useSelectedBurn } from '../burn.tsx'
import { CopyButton } from '../components/CopyButton.tsx'
import { ErrorText } from '../components/ErrorText.tsx'
import { GrottiList, listText } from '../components/GrottiList.tsx'
import { GuardedPage } from '../components/GuardedPage.tsx'
import { NoBurn } from '../components/NoBurn.tsx'
import { NoPantry } from '../components/NoPantry.tsx'
import { Refreshing } from '../components/Refreshing.tsx'
import { useShowsPantry } from '../installation.tsx'
import { useAction, useLoad } from '../load.ts'
import { isAdmin, isApproved, useViewer } from '../viewer.tsx'

export type ShoppingApi = Pick<
  ApiClient,
  | 'getEventPantry'
  | 'getMeals'
  | 'getMembers'
  | 'getPantryPlaces'
  | 'getShoppingList'
  | 'setBuyingFor'
  | 'tickShoppingItem'
  | 'untickShoppingItem'
  | 'clearShopping'
  | 'putShoppingAway'
>

const headsFrom = (text: string): number | null | undefined => {
  if (text.trim() === '') return null

  const heads = Math.floor(Number(text))

  return heads >= 1 && heads <= MOST_BUYING_FOR ? heads : undefined
}

interface Held {
  event_id: string
  list: ShoppingList
  buying_for: number | null
  items: readonly EventPantryItem[]
  meals: readonly Meal[]
  entries: readonly MemberRosterEntry[]
  cap: number
  places: readonly PantryPlace[]
}

const loadShopping = async (
  api: ShoppingApi,
  event_id: string,
  signal: AbortSignal,
): Promise<Held | { list: null }> => {
  const { list, buying_for } = await api.getShoppingList(event_id, signal)
  if (list === null) return { list }

  const [pantry, plan, roster, rooms] = await Promise.all([
    api.getEventPantry(event_id, signal),
    api.getMeals(event_id, signal),
    api.getMembers(event_id, signal),
    api.getPantryPlaces(signal),
  ])

  return {
    event_id,
    list,
    buying_for,
    items: pantry.items,
    meals: plan.meals,
    entries: roster.entries,
    cap: roster.event?.member_cap ?? 0,
    places: rooms.places,
  }
}

export const Shopping = ({ api }: { api: ShoppingApi }) =>
  useShowsPantry() ? <ShoppingShown api={api} /> : <NoPantry title="Shopping list" />

const ShoppingShown = ({ api }: { api: ShoppingApi }) => {
  const viewer = useViewer()
  const burn = useSelectedBurn()

  const { loaded, refreshing, reload } = useLoad<Held | { list: null } | null>(
    async (signal) => (burn === undefined ? null : await loadShopping(api, burn.event.id, signal)),
    {
      enabled: isApproved(viewer),
      key: burn?.event.id ?? '',
      fallback: 'Could not load the shopping list.',
      live: true,
      remember: 'shopping',
    },
  )

  return (
    <GuardedPage title="Shopping list" require="approved">
      <h1>
        Shopping list <Refreshing on={refreshing} />
      </h1>

      {loaded.status === 'loading' && <p class="form-note">Loading…</p>}
      {loaded.status === 'failed' && <ErrorText message={loaded.message} />}

      {loaded.status === 'ready' && loaded.data === null && <NoBurn absent="there is nothing to shop for" />}

      {loaded.status === 'ready' && loaded.data?.list === null && <NoList admin={isAdmin(viewer)} />}

      {loaded.status === 'ready' && loaded.data !== null && loaded.data.list !== null && (
        <ToShop
          key={loaded.data.event_id}
          api={api}
          held={loaded.data}
          admin={isAdmin(viewer)}
          reload={reload}
        />
      )}
    </GuardedPage>
  )
}

const NoList = ({ admin }: { admin: boolean }) => (
  <p class="form-note">
    This burn has no shopping list in Grotti yet.{' '}
    {admin ? (
      <>
        <a href={adminGrottiPage()}>Choose one under Organise → Grotti</a>.
      </>
    ) : (
      'An organiser can choose one.'
    )}
  </p>
)

const ToShop = ({
  api,
  held,
  admin,
  reload,
}: {
  api: ShoppingApi
  held: Held
  admin: boolean
  reload: () => Promise<void>
}) => {
  const { event_id, list, buying_for } = held
  const [typed, setTyped] = useState<string | undefined>(undefined)
  const acting = useAction(reload)
  const puttingAway = useAction(reload)
  const [gone, setGone] = useState<readonly string[]>([])
  const saving = useAction(async () => {
    await reload()
    setTyped(undefined)
  })

  const saveHeads = (isUnreadable: boolean) => {
    if (typed === undefined) return

    const wanted = isUnreadable ? undefined : headsFrom(typed)
    if (wanted === undefined || wanted === buying_for) {
      setTyped(undefined)
      return
    }

    saving.run(
      () => api.setBuyingFor(event_id, { buying_for: wanted }),
      'Could not save how many you are buying for.',
    )
  }

  const busy = acting.busy || puttingAway.busy
  const things = new Map(held.items.map((item) => [item.id, item]))
  const note = placesSaid(
    held.entries,
    held.cap,
    held.meals.filter((meal) => meal.ingredients.length > 0).map((meal) => meal.date),
  )

  return (
    <>
      <ErrorText message={acting.error} />
      <ErrorText message={saving.error} />

      <p class="row">
        <label class="shopping-heads">
          <span>Buying for</span>
          <input
            type="number"
            min={1}
            max={MOST_BUYING_FOR}
            step={1}
            inputMode="numeric"
            aria-label="Buying for how many people"
            disabled={saving.busy}
            value={typed ?? String(buying_for ?? '')}
            onInput={(entered) => setTyped(entered.currentTarget.value)}
            onBlur={(left) => saveHeads(left.currentTarget.validity.badInput)}
            onKeyDown={(pressed) => {
              if (pressed.key === 'Enter') pressed.currentTarget.blur()
            }}
          />
          <span>people</span>
        </label>
        <CopyButton value={listText(list, things)} label="Copy as text" />
      </p>

      <p class="form-note">
        {note}. Each sitting is counted for the people there that day; a number here replaces that for every
        sitting, which is where the margin goes.
      </p>

      <GrottiList
        list={list}
        things={things}
        places={held.places}
        roster={held.entries}
        admin={admin}
        busy={busy}
        onTick={(item, ticked) =>
          acting.run(
            () =>
              ticked
                ? api.tickShoppingItem(event_id, item.id, { seen: list.seen })
                : api.untickShoppingItem(event_id, item.id, { seen: list.seen }),
            'Could not save that.',
          )
        }
        onClear={(item_ids) =>
          acting.run(
            () => api.clearShopping(event_id, { item_ids, seen: list.seen }),
            'Could not clear those.',
          )
        }
        putAwayError={puttingAway.formError}
        gone={gone}
        onOpenPutAway={() => {
          puttingAway.setError(undefined)
          setGone([])
        }}
        onPutAway={(items, done) =>
          puttingAway.run(
            async () => {
              const said = await api.putShoppingAway(event_id, { items, seen: list.seen })
              setGone(list.items.filter(({ id }) => said.gone.includes(id)).map(({ name }) => name))
              done()
            },
            items.length === 1 ? 'Could not put that away.' : 'Could not put those away.',
          )
        }
      />
    </>
  )
}
