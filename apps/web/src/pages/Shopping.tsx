import type {
  Eater,
  EventPantryItem,
  Meal,
  MemberRosterEntry,
  PantryPlace,
  Shoppable,
  ShoppingListResponse,
  ShoppingRow,
  ShoppingSections,
  Sitting,
} from '@sage-burner/shared'

import {
  adminGrottiPage,
  askedSaid,
  buySaid,
  haveSaid,
  MOST_BUYING_FOR,
  placesSaid,
  shoppingSections,
  shoppingText,
  whereSaid,
} from '@sage-burner/shared'
import { useState } from 'preact/hooks'

import type { ApiClient } from '../api/client.ts'

import { useSelectedBurn } from '../burn.tsx'
import { CannotEat } from '../components/CannotEat.tsx'
import { CopyButton } from '../components/CopyButton.tsx'
import { ErrorText } from '../components/ErrorText.tsx'
import { GrottiList, listText } from '../components/GrottiList.tsx'
import { GuardedPage } from '../components/GuardedPage.tsx'
import { NoBurn } from '../components/NoBurn.tsx'
import { NoPantry } from '../components/NoPantry.tsx'
import { NAMELESS } from '../components/PersonBadge.tsx'
import { Refreshing } from '../components/Refreshing.tsx'
import { Unchecked } from '../components/Unchecked.tsx'
import { localMoment } from '../datetime.ts'
import { useShowsPantry } from '../installation.tsx'
import { useAction, useLoad } from '../load.ts'
import { isAdmin, isApproved, useViewer } from '../viewer.tsx'
import { usePhone } from '../viewport.ts'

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
  | 'markPantryBought'
  | 'unmarkPantryBought'
  | 'markIngredientBought'
  | 'unmarkIngredientBought'
>

type Tick = (row: ShoppingRow, bought: boolean) => void

const asShoppable = (item: EventPantryItem): Shoppable => ({
  ...item,
  where: whereSaid(item.places),
  need_more: item.need_more !== null,
})

const asSitting = (meal: Meal): Sitting => ({
  label: meal.label,
  date: meal.date,
  serves: meal.serves,
  lead: meal.lead === null ? null : { name: meal.lead.name ?? NAMELESS },
  ingredients: meal.ingredients,
})

const boughtBy = (row: ShoppingRow): string => {
  if (row.bought === null) return ''

  const who = row.bought.by === null ? 'somebody who has left' : (row.bought.by_name ?? NAMELESS)

  return `${who} · ${localMoment(row.bought.at)}`
}

const headsFrom = (text: string): number | null | undefined => {
  if (text.trim() === '') return null

  const heads = Math.floor(Number(text))

  return heads >= 1 && heads <= MOST_BUYING_FOR ? heads : undefined
}

interface Held {
  event_id: string
  items: readonly EventPantryItem[]
  meals: readonly Meal[]
  entries: readonly MemberRosterEntry[]
  cap: number
  shopping: ShoppingListResponse
  places: readonly PantryPlace[]
}

export const Shopping = ({ api }: { api: ShoppingApi }) =>
  useShowsPantry() ? <ShoppingShown api={api} /> : <NoPantry title="Shopping list" />

const ShoppingShown = ({ api }: { api: ShoppingApi }) => {
  const viewer = useViewer()
  const burn = useSelectedBurn()

  const { loaded, refreshing, reload } = useLoad<Held | null>(
    async (signal) => {
      if (burn === undefined) return null

      const [pantry, plan, roster, shopping, rooms] = await Promise.all([
        api.getEventPantry(burn.event.id, signal),
        api.getMeals(burn.event.id, signal),
        api.getMembers(burn.event.id, signal),
        api.getShoppingList(burn.event.id, signal),
        api.getPantryPlaces(signal),
      ])

      return {
        event_id: burn.event.id,
        items: pantry.items,
        meals: plan.meals,
        entries: roster.entries,
        cap: roster.event?.member_cap ?? 0,
        shopping,
        places: rooms.places,
      }
    },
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

      {loaded.status === 'ready' && loaded.data !== null && (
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
  const { event_id } = held
  const { list, buying_for } = held.shopping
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
  const sittings = held.meals.map(asSitting)
  const things = new Map(held.items.map((item) => [item.id, item]))
  const sections = shoppingSections({
    items: held.items.map(asShoppable),
    sittings,
    entries: held.entries,
    cap: held.cap,
    buying_for: typed === undefined ? buying_for : (headsFrom(typed) ?? null),
  })
  const note = placesSaid(
    held.entries,
    held.cap,
    sittings.filter((sitting) => sitting.ingredients.length > 0).map((sitting) => sitting.date),
  )

  const tick: Tick = (row, bought) => {
    acting.run(async () => {
      if (row.pantry_item_id !== null) {
        return bought
          ? await api.markPantryBought(event_id, row.pantry_item_id)
          : await api.unmarkPantryBought(event_id, row.pantry_item_id)
      }

      for (const id of row.ingredient_ids) {
        await (bought ? api.markIngredientBought(id) : api.unmarkIngredientBought(id))
      }

      return undefined
    }, 'Could not save that.')
  }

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
        <CopyButton
          value={list === null ? shoppingText(sections) : listText(list, things)}
          label="Copy as text"
        />
      </p>

      <p class="form-note">
        {note}. Each sitting is counted for the people there that day; a number here replaces that for every
        sitting, which is where the margin goes.
        {list === null && ' Amounts round up to whole pieces and packets and to a tenth of a kilo or litre.'}
      </p>

      {list === null ? (
        <>
          {admin && (
            <p class="form-note">
              This burn has no shopping list in Grotti yet.{' '}
              <a href={adminGrottiPage()}>Choose one under Organise → Grotti</a>.
            </p>
          )}
          <List sections={sections} roster={held.entries} busy={busy} onTick={tick} />
        </>
      ) : (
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
      )}
    </>
  )
}

const List = ({
  sections,
  roster,
  busy,
  onTick,
}: {
  sections: ShoppingSections
  roster: readonly Eater[]
  busy: boolean
  onTick: Tick
}) => {
  const [showingEnough, setShowingEnough] = useState(false)
  const phone = usePhone()

  const Rows = phone ? PhoneRows : WideRows

  return (
    <>
      <section>
        <h2>From the pantry</h2>
        <p class="form-note">What the meals and the hearts ask for, less what is already in the house.</p>

        {sections.pantry.length === 0 ? (
          <p class="form-note">
            Nothing is waiting to be bought. Hearts on the Meals and Pantry pages fill this list, and so do
            the ingredients of a sitting.
          </p>
        ) : (
          <Rows rows={sections.pantry} roster={roster} bought={false} busy={busy} onTick={onTick} />
        )}

        {sections.enough.length > 0 && (
          <p>
            <button
              type="button"
              class="link-button"
              aria-expanded={showingEnough}
              onClick={() => setShowingEnough(!showingEnough)}
            >
              {showingEnough ? 'Hide' : 'Show'} the {sections.enough.length} thing
              {sections.enough.length === 1 ? '' : 's'} there is enough of
            </button>
          </p>
        )}

        {showingEnough && (
          <Rows rows={sections.enough} roster={roster} bought={false} busy={busy} onTick={onTick} />
        )}
      </section>

      {sections.special.length > 0 && (
        <section>
          <h2>Special for a meal</h2>
          <p class="form-note">Not in the pantry. Written by the cook as it is here.</p>
          <Rows rows={sections.special} roster={roster} bought={false} busy={busy} onTick={onTick} />
        </section>
      )}

      {sections.bought.length > 0 && (
        <section>
          <h2>Bought</h2>
          <Rows rows={sections.bought} roster={roster} bought busy={busy} onTick={onTick} />
        </section>
      )}
    </>
  )
}

interface RowsProps {
  rows: readonly ShoppingRow[]
  roster: readonly Eater[]
  bought: boolean
  busy: boolean
  onTick: Tick
}

const PhoneRows = ({ rows, roster, bought, busy, onTick }: RowsProps) => (
  <ul class="shopping-list">
    {rows.map((row) => (
      <li key={row.key}>
        <label class={bought ? 'shopping-row is-bought' : 'shopping-row'}>
          <input
            type="checkbox"
            class="shopping-tick"
            checked={bought}
            disabled={busy}
            aria-label={`Bought ${row.name}`}
            onChange={(ticked) => onTick(row, ticked.currentTarget.checked)}
          />
          <span class="shopping-what">
            <span class="shopping-name">{row.name}</span>
            <span class="form-note">
              {[
                ...(row.pantry_item_id === null ? [] : [haveSaid(row)]),
                ...(row.where === '' ? [] : [row.where]),
              ].join(' · ')}
            </span>
            <span class="form-note">{askedSaid(row)}</span>
            {bought && <span class="form-note">{boughtBy(row)}</span>}
            {row.unchecked && <Unchecked />}
            <CannotEat allergies={row.allergies} roster={roster} />
          </span>
          <span class="shopping-buy">{buySaid(row)}</span>
        </label>
      </li>
    ))}
  </ul>
)

const WideRows = ({ rows, roster, bought, busy, onTick }: RowsProps) => (
  <table class="shopping-table">
    <thead>
      <tr>
        <th scope="col">
          <span class="visually-hidden">Bought</span>
        </th>
        <th scope="col">Thing</th>
        <th scope="col">Need</th>
        <th scope="col">Have</th>
        <th scope="col">Buy</th>
        <th scope="col">Where it lives</th>
        <th scope="col">Asked for by</th>
      </tr>
    </thead>
    <tbody>
      {rows.map((row) => (
        <tr key={row.key} class={bought ? 'is-bought' : undefined}>
          <td>
            <input
              type="checkbox"
              class="shopping-tick"
              checked={bought}
              disabled={busy}
              aria-label={`Bought ${row.name}`}
              onChange={(ticked) => onTick(row, ticked.currentTarget.checked)}
            />
          </td>
          <th scope="row">
            <span class="shopping-name">{row.name}</span>
            {row.pantry_item_id === null && <span class="ingredient-mark is-special">special buy</span>}
          </th>
          <td class="shopping-figure">{row.need === null ? '' : `${row.need} ${row.unit}`}</td>
          <td class="shopping-figure form-note">{row.pantry_item_id === null ? '' : haveSaid(row)}</td>
          <td class="shopping-figure">
            {buySaid(row)}
            {bought && <span class="form-note">{boughtBy(row)}</span>}
          </td>
          <td class="form-note">{row.where}</td>
          <td class="form-note">
            {askedSaid(row)}
            {row.unchecked && <Unchecked />}
            <CannotEat allergies={row.allergies} roster={roster} />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
)
