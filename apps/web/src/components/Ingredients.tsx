import type {
  AllergyTag,
  Eater,
  Meal,
  MealIngredient,
  MealIngredientCreateInput,
  PantryItem,
} from '@sage-burner/shared'

import {
  cannotEat,
  dayName,
  haveSaid,
  MAX_OPTION_LABEL,
  MAX_UNIT,
  membersPage,
  profilePage,
  whereSaid,
} from '@sage-burner/shared'
import { useEffect, useState } from 'preact/hooks'

import { useShowsPantry } from '../installation.tsx'
import { IconButton } from './IconButton.tsx'
import { PantryNote } from './PantryNote.tsx'
import { NAMELESS } from './PersonBadge.tsx'
import { Unchecked } from './Unchecked.tsx'

const MATCHES = 6

export interface IngredientsProps {
  meal: Meal
  eventId: string
  pantry: readonly PantryItem[]
  roster: readonly Eater[]
  heads: number | null
  busy: boolean
  onServes: (serves: number) => void
  onAdd: (line: MealIngredientCreateInput) => void
  onAmount: (id: string, amount: number | null) => void
  onRemove: (id: string) => void
}

type Picked = { kind: 'pick'; item: PantryItem } | { kind: 'written'; name: string }

const amountOf = (text: string): number | null | undefined => {
  if (text.trim() === '') return null

  const amount = Number(text.replace(',', '.'))

  return Number.isFinite(amount) && amount >= 0 ? amount : undefined
}

const shown = (amount: number | null): string => (amount === null ? '' : String(amount))

const useTypedOver = (saved: string) => {
  const [typed, setTyped] = useState<string | undefined>(undefined)
  useEffect(() => setTyped(undefined), [saved])

  return [typed, setTyped] as const
}

const idOf = (tag: AllergyTag): string => tag.id

const noteOn = (pantry: readonly PantryItem[], itemId: string | null): string =>
  itemId === null ? '' : (pantry.find((item) => item.id === itemId)?.note ?? '')

const standing = (item: {
  places: PantryItem['places']
  unit: string
  stock_level: PantryItem['stock_level']
  stock_amount: number | null
}): string => [whereSaid(item.places), haveSaid(item)].filter((part) => part !== '').join(' · ')

export const Ingredients = ({
  meal,
  eventId,
  pantry,
  roster,
  heads,
  busy,
  onServes,
  onAdd,
  onAmount,
  onRemove,
}: IngredientsProps) => {
  const counted = useShowsPantry()

  return (
    <section class="ingredients">
      <div class="ingredients-head">
        <h3>Ingredients</h3>
        <Serves meal={meal} busy={busy} onServes={onServes} />
      </div>

      <p class="form-note">
        Write it for any number.{' '}
        {counted && (
          <>
            The shopping list scales it to the {heads === null ? 'people' : `${heads}`} who are here on{' '}
            {dayName(meal.date)}.
          </>
        )}
        {!counted && heads !== null && (
          <>
            {heads} are here on {dayName(meal.date)}.
          </>
        )}
      </p>

      <ul class="ingredient-list">
        {meal.ingredients.map((line) => (
          <Row
            key={line.id}
            line={line}
            note={noteOn(pantry, line.pantry_item_id)}
            date={meal.date}
            eventId={eventId}
            roster={roster}
            heads={heads}
            counted={counted}
            busy={busy}
            onAmount={onAmount}
            onRemove={onRemove}
          />
        ))}
      </ul>

      <AddIngredient meal={meal} pantry={pantry} counted={counted} busy={busy} onAdd={onAdd} />
    </section>
  )
}

const Serves = ({
  meal,
  busy,
  onServes,
}: {
  meal: Meal
  busy: boolean
  onServes: (serves: number) => void
}) => {
  const [typed, setTyped] = useTypedOver(String(meal.serves))

  const save = () => {
    if (typed === undefined) return

    const serves = Number(typed)
    if (Number.isInteger(serves) && serves >= 1 && serves !== meal.serves) onServes(serves)
  }

  return (
    <label class="ingredient-serves">
      <span>Feeds</span>
      <input
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        aria-label={`How many ${meal.label} feeds`}
        disabled={busy}
        value={typed ?? String(meal.serves)}
        onInput={(typing) => setTyped(typing.currentTarget.value)}
        onBlur={save}
        onKeyDown={(press) => {
          if (press.key === 'Enter') press.currentTarget.blur()
        }}
      />
      <span>people</span>
    </label>
  )
}

const Row = ({
  line,
  note,
  date,
  eventId,
  roster,
  heads,
  counted,
  busy,
  onAmount,
  onRemove,
}: {
  line: MealIngredient
  note: string
  date: string
  eventId: string
  roster: readonly Eater[]
  heads: number | null
  counted: boolean
  busy: boolean
  onAmount: (id: string, amount: number | null) => void
  onRemove: (id: string) => void
}) => {
  const [typed, setTyped] = useTypedOver(`${shown(line.amount)} ${line.unit}`)

  const save = () => {
    if (typed === undefined) return

    const amount = amountOf(typed)
    if (amount !== undefined && amount !== line.amount) onAmount(line.id, amount)
  }

  return (
    <li class="ingredient-row">
      <span class="ingredient-what">
        <span class="ingredient-name">
          {line.name}{' '}
          <span class={line.pantry === null ? 'ingredient-mark is-special' : 'ingredient-mark is-pantry'}>
            {line.pantry === null ? 'special buy' : 'pantry'}
          </span>{' '}
          <PantryNote what={line.name} note={note} />
        </span>
        {counted && line.pantry !== null && <span class="form-note">{standing(line.pantry)}</span>}
        {line.pantry?.unchecked === true && <Unchecked />}
        {line.pantry !== null && heads !== null && line.pantry.allergies.length > 0 && (
          <Warning
            allergies={line.pantry.allergies}
            date={date}
            eventId={eventId}
            roster={roster}
            heads={heads}
          />
        )}
      </span>

      <input
        type="text"
        inputMode="decimal"
        class="ingredient-amount"
        aria-label={`Amount of ${line.name}`}
        disabled={busy}
        value={typed ?? shown(line.amount)}
        onInput={(typing) => setTyped(typing.currentTarget.value)}
        onBlur={save}
        onKeyDown={(press) => {
          if (press.key === 'Enter') press.currentTarget.blur()
        }}
      />
      <span class="form-note ingredient-unit">{line.amount === null ? 'to taste' : line.unit}</span>

      <IconButton
        icon="close"
        label={`Remove ${line.name}`}
        disabled={busy}
        onClick={() => onRemove(line.id)}
      />
    </li>
  )
}

const Warning = ({
  allergies,
  date,
  eventId,
  roster,
  heads,
}: {
  allergies: readonly AllergyTag[]
  date: string
  eventId: string
  roster: readonly Eater[]
  heads: number
}) => {
  const { who, others } = cannotEat(roster, date, allergies.map(idOf))

  if (who.length === 0 && others === 0) return null

  return (
    <span class="allergy-warning">
      {who.length > 0 && (
        <span>
          {who.length} of the {heads} here on {dayName(date)} cannot eat this:{' '}
          {who.map((one, at) => (
            <span key={one.account_id}>
              {at === 0 ? '' : ', '}
              <a href={profilePage(one.account_id)}>{one.name ?? NAMELESS}</a>
            </span>
          ))}
          .
        </span>
      )}
      {others > 0 && (
        <span class="form-note">
          {others} more wrote something under Other — <a href={membersPage(eventId)}>see the roster</a>.
        </span>
      )}
    </span>
  )
}

const Tags = ({ allergies }: { allergies: readonly AllergyTag[] }) => (
  <>
    {allergies.map((tag) => (
      <span key={tag.id} class="allergy-tag">
        {tag.label}
      </span>
    ))}
  </>
)

const AddIngredient = ({
  meal,
  pantry,
  counted,
  busy,
  onAdd,
}: {
  meal: Meal
  pantry: readonly PantryItem[]
  counted: boolean
  busy: boolean
  onAdd: (line: MealIngredientCreateInput) => void
}) => {
  const [looking, setLooking] = useState('')
  const [highlighted, setHighlighted] = useState(0)
  const [picked, setPicked] = useState<Picked | undefined>(undefined)

  const matches = pantry
    .filter(
      (item) => item.withdrawn_at === null && item.name.toLowerCase().includes(looking.trim().toLowerCase()),
    )
    .slice(0, MATCHES)

  const highlightedNote = looking.trim() === '' ? '' : (matches[highlighted]?.note ?? '')

  const take = (at: number) => {
    const item = matches[at]

    setLooking('')
    setHighlighted(0)
    setPicked(item === undefined ? { kind: 'written', name: looking.trim() } : { kind: 'pick', item })
  }

  if (picked !== undefined) {
    return (
      <Filling
        picked={picked}
        busy={busy}
        onAdd={(line) => {
          setPicked(undefined)
          onAdd(line)
        }}
        onCancel={() => setPicked(undefined)}
      />
    )
  }

  return (
    <div class="ingredient-add">
      <input
        type="text"
        maxLength={MAX_OPTION_LABEL}
        placeholder="Add an ingredient"
        aria-label={`Add an ingredient to ${meal.label}`}
        disabled={busy}
        value={looking}
        onInput={(typing) => {
          setLooking(typing.currentTarget.value)
          setHighlighted(0)
        }}
        onKeyDown={(press) => {
          if (press.key === 'ArrowDown') {
            press.preventDefault()
            setHighlighted(Math.min(highlighted + 1, matches.length))
          }
          if (press.key === 'ArrowUp') {
            press.preventDefault()
            setHighlighted(Math.max(highlighted - 1, 0))
          }
          if (press.key === 'Enter') {
            press.preventDefault()
            if (looking.trim() !== '') take(highlighted)
          }
        }}
      />

      {looking.trim() !== '' && (
        <div class="ingredient-matches">
          {matches.map((item, at) => (
            <button
              key={item.id}
              type="button"
              class={at === highlighted ? 'ingredient-match is-on' : 'ingredient-match'}
              aria-current={at === highlighted}
              disabled={busy}
              onClick={() => take(at)}
            >
              <span>
                {item.name} <span class="form-note">{item.unit}</span> <Tags allergies={item.allergies} />
                {item.unchecked && <Unchecked />}
              </span>
              {counted && <span class="form-note">{standing(item)}</span>}
            </button>
          ))}

          <button
            type="button"
            class={matches.length === highlighted ? 'ingredient-match is-on' : 'ingredient-match'}
            aria-current={matches.length === highlighted}
            disabled={busy}
            onClick={() => take(matches.length)}
          >
            <span>Use “{looking.trim()}” as written</span>
            <span class="form-note">A special buy, not in the pantry</span>
          </button>
        </div>
      )}

      {highlightedNote !== '' && <p class="form-note">{highlightedNote}</p>}
    </div>
  )
}

const Filling = ({
  picked,
  busy,
  onAdd,
  onCancel,
}: {
  picked: Picked
  busy: boolean
  onAdd: (line: MealIngredientCreateInput) => void
  onCancel: () => void
}) => {
  const [unit, setUnit] = useState(picked.kind === 'pick' ? picked.item.unit : 'pcs')
  const [amount, setAmount] = useState('')

  const name = picked.kind === 'pick' ? picked.item.name : picked.name
  const asked = amountOf(amount)

  return (
    <div class="ingredient-add">
      <p class="row">
        <span class="ingredient-name">{name}</span>

        {picked.kind === 'written' && (
          <input
            type="text"
            class="ingredient-unit-input"
            maxLength={MAX_UNIT}
            aria-label={`Unit for ${name}`}
            disabled={busy}
            value={unit}
            onInput={(typing) => setUnit(typing.currentTarget.value)}
          />
        )}

        <input
          type="text"
          inputMode="decimal"
          class="ingredient-amount"
          placeholder="Amount"
          aria-label={`Amount of ${name}`}
          disabled={busy}
          value={amount}
          onInput={(typing) => setAmount(typing.currentTarget.value)}
        />

        {picked.kind === 'pick' && <span class="form-note ingredient-unit">{picked.item.unit}</span>}

        {picked.kind === 'pick' && picked.item.note.trim() !== '' && (
          <span class="form-note">{picked.item.note}</span>
        )}

        <button
          type="button"
          disabled={busy || asked === undefined || (picked.kind === 'written' && unit.trim() === '')}
          onClick={() =>
            onAdd(
              picked.kind === 'pick'
                ? { pantry_item_id: picked.item.id, amount: asked ?? null }
                : { name, unit: unit.trim(), amount: asked ?? null },
            )
          }
        >
          Add
        </button>
        <button type="button" class="link-button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </p>
    </div>
  )
}
