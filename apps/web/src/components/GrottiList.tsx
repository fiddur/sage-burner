import type {
  Eater,
  EventPantryItem,
  PantryPlace,
  Quantity,
  ShoppingItem,
  ShoppingList,
  ThingPutAway,
} from '@sage-burner/shared'

import {
  adminGrottiPage,
  grottiListText,
  grottiSections,
  haveSaid,
  MAX_GROTTI_UNIT,
  MOST_IN_GROTTI,
  quantitiesSaid,
  quantitySaid,
  reasonsSaid,
  summedIn,
  whereSaid,
} from '@sage-burner/shared'
import { useState } from 'preact/hooks'

import type { FormErrorState } from './FormError.tsx'

import { localMoment } from '../datetime.ts'
import { usePhone } from '../viewport.ts'
import { CannotEat } from './CannotEat.tsx'
import { ErrorText } from './ErrorText.tsx'
import { FormError } from './FormError.tsx'
import { GrottiTroubleNote } from './GrottiTroubleNote.tsx'
import { Unchecked } from './Unchecked.tsx'

type OnPutAway = (items: ThingPutAway[], done: () => void) => void

export type Things = ReadonlyMap<string, EventPantryItem>

export const thingFor = (item: ShoppingItem, things: Things): EventPantryItem | undefined =>
  item.pantry_item_id === null ? undefined : things.get(item.pantry_item_id)

const whereOf = (item: ShoppingItem, things: Things): string =>
  whereSaid(thingFor(item, things)?.places ?? [])

const haveOf = (item: ShoppingItem, things: Things): string => {
  const thing = thingFor(item, things)

  return thing === undefined ? '' : haveSaid(thing)
}

export const listText = (list: ShoppingList, things: Things): string =>
  grottiListText(list.items, (item) => whereOf(item, things))

const boughtSaid = (item: ShoppingItem): string =>
  item.bought
    .map(({ amount, unit, by_name }) =>
      [...(amount === null ? [] : [quantitySaid({ amount, unit })]), `bought by ${by_name}`].join(' '),
    )
    .join(' · ')

const KEPT = 'Somebody took this off while it was being changed. An organiser can settle it in Grotti.'

interface RowsProps {
  items: readonly ShoppingItem[]
  things: Things
  roster: readonly Eater[]
  off: boolean
  onTick: (item: ShoppingItem, ticked: boolean) => void
}

export const GrottiList = ({
  list,
  things,
  places,
  roster,
  admin,
  busy,
  onTick,
  onClear,
  putAwayError,
  onOpenPutAway,
  onPutAway,
}: {
  list: ShoppingList
  things: Things
  places: readonly PantryPlace[]
  roster: readonly Eater[]
  admin: boolean
  busy: boolean
  onTick: (item: ShoppingItem, ticked: boolean) => void
  onClear: (itemIds: string[]) => void
  putAwayError: FormErrorState
  onOpenPutAway: () => void
  onPutAway: OnPutAway
}) => {
  const [showingHome, setShowingHome] = useState(false)
  const phone = usePhone()
  const Rows = phone ? PhoneRows : WideRows
  const { to_buy, at_home, in_cart } = grottiSections(list.items)
  const rows = { things, roster, off: busy || list.gone, onTick }

  return (
    <>
      <p class="row">
        <strong>{list.name}</strong> <a href={list.url}>Open in Grotti</a>
      </p>

      {list.gone && (
        <ErrorText
          message="This list has been deleted in Grotti, or is no longer shared with Sage Burner. What is below is how it was."
          link={admin ? { href: adminGrottiPage(), label: 'Choose another list' } : undefined}
        />
      )}
      <GrottiTroubleNote trouble={list.trouble} read_at={list.read_at} />

      <section>
        <h2>To buy</h2>
        {to_buy.length === 0 ? (
          <p class="form-note">
            Nothing is waiting to be bought. Hearts on the Meals and Pantry pages fill this list, and so do
            the ingredients of a sitting.
          </p>
        ) : (
          <Rows items={to_buy} {...rows} />
        )}
      </section>

      {at_home.length > 0 && (
        <section>
          <h2>Already at home</h2>
          <p>
            <button
              type="button"
              class="link-button"
              aria-expanded={showingHome}
              onClick={() => setShowingHome(!showingHome)}
            >
              {showingHome ? 'Hide' : 'Show'} the {at_home.length} thing
              {at_home.length === 1 ? '' : 's'} there is enough of
            </button>
          </p>
          {showingHome && <Rows items={at_home} {...rows} />}
        </section>
      )}

      {in_cart.length > 0 && (
        <Cart
          items={in_cart}
          things={things}
          places={places}
          off={rows.off}
          onTick={onTick}
          onClear={onClear}
          putAwayError={putAwayError}
          onOpenPutAway={onOpenPutAway}
          onPutAway={onPutAway}
        />
      )}

      {list.ticked_before.length > 0 && (
        <p class="form-note">
          Ticked off here before this burn had a list in Grotti, so not asked for:{' '}
          {list.ticked_before.join(', ')}.
        </p>
      )}
    </>
  )
}

const Tick = ({ item, off, onTick }: { item: ShoppingItem; off: boolean; onTick: RowsProps['onTick'] }) => (
  <input
    type="checkbox"
    class="shopping-tick"
    checked={item.ticked !== null}
    disabled={off}
    aria-label={`Bought ${item.name}`}
    onChange={(ticked) => onTick(item, ticked.currentTarget.checked)}
  />
)

const neededSaid = (item: ShoppingItem): string => {
  const needed = quantitiesSaid(item.needed)

  return needed === quantitiesSaid(item.to_buy) || needed === '' ? '' : `${needed} needed`
}

const Notes = ({ notes }: { notes: readonly string[] }) => (
  <>
    {notes
      .filter((note) => note !== '')
      .map((note) => (
        <span key={note} class="form-note">
          {note}
        </span>
      ))}
  </>
)

const Eating = ({ thing, roster }: { thing: EventPantryItem | undefined; roster: readonly Eater[] }) => (
  <>
    {thing?.unchecked === true && <Unchecked />}
    <CannotEat allergies={thing?.allergies ?? []} roster={roster} />
  </>
)

const joined = (parts: readonly string[]): string => parts.filter((part) => part !== '').join(' · ')

const PhoneRows = ({ items, things, roster, off, onTick }: RowsProps) => (
  <ul class="shopping-list">
    {items.map((item) => (
      <li key={item.id}>
        <label class="shopping-row">
          <Tick item={item} off={off} onTick={onTick} />
          <span class="shopping-what">
            <span class="shopping-name">{item.name}</span>
            <Notes
              notes={[
                joined([neededSaid(item), haveOf(item, things), whereOf(item, things)]),
                reasonsSaid(item),
                boughtSaid(item),
                item.kept ? KEPT : '',
              ]}
            />
            <Eating thing={thingFor(item, things)} roster={roster} />
          </span>
          <span class="shopping-buy">{quantitiesSaid(item.to_buy)}</span>
        </label>
      </li>
    ))}
  </ul>
)

const WideRows = ({ items, things, roster, off, onTick }: RowsProps) => (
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
      {items.map((item) => (
        <tr key={item.id}>
          <td>
            <Tick item={item} off={off} onTick={onTick} />
          </td>
          <th scope="row">
            <span class="shopping-name">{item.name}</span>
          </th>
          <td class="shopping-figure">{quantitiesSaid(item.needed)}</td>
          <td class="shopping-figure form-note">{haveOf(item, things)}</td>
          <td class="shopping-figure">{quantitiesSaid(item.to_buy)}</td>
          <td class="form-note">{whereOf(item, things)}</td>
          <td class="shopping-why">
            <Notes notes={[reasonsSaid(item), boughtSaid(item), item.kept ? KEPT : '']} />
            <Eating thing={thingFor(item, things)} roster={roster} />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
)

const askedFor = (item: Pick<ShoppingItem, 'needed' | 'to_buy'>): readonly Quantity[] =>
  item.to_buy.length > 0 ? item.to_buy : item.needed

const Cart = ({
  items,
  things,
  places,
  off,
  onTick,
  onClear,
  putAwayError,
  onOpenPutAway,
  onPutAway,
}: {
  items: readonly ShoppingItem[]
  things: Things
  places: readonly PantryPlace[]
  off: boolean
  onTick: RowsProps['onTick']
  onClear: (itemIds: string[]) => void
  putAwayError: FormErrorState
  onOpenPutAway: () => void
  onPutAway: OnPutAway
}) => {
  const [putting, setPutting] = useState<string | undefined>(undefined)
  const [puttingAll, setPuttingAll] = useState(false)

  return (
    <section>
      <h2>In the cart</h2>

      {puttingAll ? (
        <PutAwayAll
          items={items}
          things={things}
          places={places}
          off={off}
          error={putAwayError}
          onCancel={() => setPuttingAll(false)}
          onSave={(wanted) => onPutAway(wanted, () => setPuttingAll(false))}
        />
      ) : (
        <>
          {items.length > 1 && (
            <p>
              <button
                type="button"
                class="shopping-put-all"
                disabled={off}
                onClick={() => {
                  onOpenPutAway()
                  setPutting(undefined)
                  setPuttingAll(true)
                }}
              >
                Put everything away…
              </button>
            </p>
          )}
          <ul class="shopping-list">
            {items.map((item) => (
              <li key={item.id} class="shopping-carted">
                <div class="shopping-carted-row">
                  <label class="shopping-row is-bought">
                    <Tick item={item} off={off} onTick={onTick} />
                    <span class="shopping-what">
                      <span class="shopping-name">{item.name}</span>
                      <Notes
                        notes={[
                          item.ticked === null
                            ? ''
                            : `${item.ticked.by_name} · ${localMoment(item.ticked.at)}`,
                          item.kept ? KEPT : '',
                        ]}
                      />
                    </span>
                    <span class="shopping-buy">{quantitiesSaid(askedFor(item))}</span>
                  </label>
                  {putting !== item.id && (
                    <button
                      type="button"
                      aria-label={`Put away ${item.name}`}
                      disabled={off}
                      onClick={() => {
                        onOpenPutAway()
                        setPutting(item.id)
                      }}
                    >
                      Put away…
                    </button>
                  )}
                </div>

                {putting === item.id && (
                  <PutAway
                    item={item}
                    thing={thingFor(item, things)}
                    places={places}
                    off={off}
                    error={putAwayError}
                    onCancel={() => setPutting(undefined)}
                    onSave={(wanted) => onPutAway([wanted], () => setPutting(undefined))}
                  />
                )}
              </li>
            ))}
          </ul>

          <p>
            <button type="button" disabled={off} onClick={() => onClear(items.map((item) => item.id))}>
              Clear without counting
            </button>
          </p>
          <p class="form-note">
            Takes them off the list as bought, but the pantry is not told that there is more of anything.
          </p>
        </>
      )}
    </section>
  )
}

export const startingWith = (
  item: Pick<ShoppingItem, 'needed' | 'to_buy'>,
  unit: string | undefined,
): Partial<Quantity> => {
  const all = askedFor(item)
  const [first, ...others] = all

  if (first === undefined) return { unit }
  if (others.length === 0) return first

  const counted = unit ?? first.unit

  return { amount: summedIn(all, counted), unit: counted }
}

interface Filled {
  place_id: string
  amount: string
  unit: string
}

const filledFor = (item: ShoppingItem, thing: EventPantryItem | undefined): Filled => {
  const { amount, unit = 'pcs' } = startingWith(item, thing?.unit)

  return {
    place_id: thing?.places[0]?.place_id ?? '',
    amount: amount === undefined ? '' : String(Number(amount.toFixed(3))),
    unit,
  }
}

const putAwayFrom = (item_id: string, { place_id, amount, unit }: Filled): ThingPutAway | undefined => {
  const wanted = amount.trim() === '' ? null : Number(amount)
  if (unit.trim() === '' || (wanted !== null && (!Number.isFinite(wanted) || wanted < 0))) return undefined

  return { item_id, place_id: place_id === '' ? null : place_id, amount: wanted, unit: unit.trim() }
}

const PutAwayFields = ({
  filled,
  places,
  off,
  named,
  onFill,
}: {
  filled: Filled
  places: readonly PantryPlace[]
  off: boolean
  named?: 'visually-hidden'
  onFill: (changed: Partial<Filled>) => void
}) => (
  <>
    <label class="field shopping-put-away-figure">
      <span class={named}>Amount</span>
      <input
        type="number"
        min={0}
        max={MOST_IN_GROTTI}
        step="any"
        inputMode="decimal"
        disabled={off}
        value={filled.amount}
        onInput={(typed) => onFill({ amount: typed.currentTarget.value })}
      />
    </label>
    <label class="field shopping-put-away-figure">
      <span class={named}>Unit</span>
      <input
        type="text"
        maxLength={MAX_GROTTI_UNIT}
        required
        pattern=".*\S.*"
        disabled={off}
        value={filled.unit}
        onInput={(typed) => onFill({ unit: typed.currentTarget.value })}
      />
    </label>
    <label class="field">
      <span class={named}>Room</span>
      <select
        disabled={off}
        value={filled.place_id}
        onChange={(chosen) => onFill({ place_id: chosen.currentTarget.value })}
      >
        {places.map((place) => (
          <option key={place.id} value={place.id}>
            {place.name}
          </option>
        ))}
        <option value="">No room</option>
      </select>
    </label>
  </>
)

const PutAwayNote = () => (
  <p class="form-note">It is added to what is there. Leave the amount empty when nobody has measured.</p>
)

const PutAway = ({
  item,
  thing,
  places,
  off,
  error,
  onCancel,
  onSave,
}: {
  item: ShoppingItem
  thing: EventPantryItem | undefined
  places: readonly PantryPlace[]
  off: boolean
  error: FormErrorState
  onCancel: () => void
  onSave: (wanted: ThingPutAway) => void
}) => {
  const [filled, setFilled] = useState(() => filledFor(item, thing))
  const wanted = putAwayFrom(item.id, filled)

  return (
    <form
      class="shopping-put-away"
      aria-label={`Put away ${item.name}`}
      onSubmit={(submitted) => {
        submitted.preventDefault()
        if (wanted !== undefined) onSave(wanted)
      }}
    >
      <PutAwayFields
        filled={filled}
        places={places}
        off={off}
        onFill={(changed) => setFilled((was) => ({ ...was, ...changed }))}
      />
      <FormError error={error} />
      <p class="row">
        <button type="submit" disabled={off || wanted === undefined}>
          Save
        </button>
        <button type="button" class="link-button" disabled={off} onClick={onCancel}>
          Cancel
        </button>
      </p>
      <PutAwayNote />
    </form>
  )
}

interface FilledRow extends Filled {
  ticked: boolean
}

const PutAwayAll = ({
  items,
  things,
  places,
  off,
  error,
  onCancel,
  onSave,
}: {
  items: readonly ShoppingItem[]
  things: Things
  places: readonly PantryPlace[]
  off: boolean
  error: FormErrorState
  onCancel: () => void
  onSave: (wanted: ThingPutAway[]) => void
}) => {
  const startOf = (item: ShoppingItem): FilledRow => ({
    ...filledFor(item, thingFor(item, things)),
    ticked: true,
  })
  const [held, setHeld] = useState<ReadonlyMap<string, FilledRow>>(
    () => new Map(items.map((item) => [item.id, startOf(item)])),
  )

  const rows = items.map((item) => ({ item, filled: held.get(item.id) ?? startOf(item) }))
  const ticked = rows.filter(({ filled }) => filled.ticked)
  const wanted = ticked.flatMap(({ item, filled }) => putAwayFrom(item.id, filled) ?? [])

  return (
    <form
      class="shopping-put-away"
      aria-label="Put away everything in the cart"
      onSubmit={(submitted) => {
        submitted.preventDefault()
        onSave(wanted)
      }}
    >
      <PutAwayNote />
      {rows.map(({ item, filled }) => {
        const fill = (changed: Partial<FilledRow>) =>
          setHeld((was) => new Map(was).set(item.id, { ...(was.get(item.id) ?? filled), ...changed }))

        return (
          <fieldset key={item.id} class="shopping-put-away">
            <legend class="visually-hidden">{item.name}</legend>
            <label class="field-inline">
              <input
                type="checkbox"
                class="shopping-tick"
                aria-label={`Put away ${item.name}`}
                checked={filled.ticked}
                disabled={off}
                onChange={(changed) => fill({ ticked: changed.currentTarget.checked })}
              />
              <span class="shopping-name">{item.name}</span>
            </label>
            <PutAwayFields
              filled={filled}
              places={places}
              off={off || !filled.ticked}
              named="visually-hidden"
              onFill={fill}
            />
          </fieldset>
        )
      })}
      <FormError error={error} />
      <p class="row">
        <button type="submit" disabled={off || ticked.length === 0}>
          Put it all away
        </button>
        <button type="button" class="link-button" disabled={off} onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  )
}
