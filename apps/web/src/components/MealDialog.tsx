import type {
  Eater,
  EventAttendeesResponse,
  Meal,
  MealIngredientCreateInput,
  MealUpdate,
  PantryItem,
} from '@sage-burner/shared'

import { MAX_OPTION_LABEL } from '@sage-burner/shared'
import { useState } from 'preact/hooks'

import { useTypedOver } from '../typed-over.ts'
import { usePhone } from '../viewport.ts'
import { DreamPanel } from './DreamPanel.tsx'
import { HelperStrip } from './HelperStrip.tsx'
import { Icon } from './Icon.tsx'
import { Ingredients } from './Ingredients.tsx'

type Person = EventAttendeesResponse['attendees'][number]

export const MealDialog = ({
  meal,
  eventId,
  attendees,
  pantry,
  roster,
  heads,
  viewerId,
  busy,
  error,
  tally,
  onClose,
  onLead,
  onStand,
  onIdea,
  onEdit,
  onAddIngredient,
  onIngredientAmount,
  onRemoveIngredient,
}: {
  meal: Meal
  eventId: string
  attendees: readonly Person[]
  pantry: readonly PantryItem[]
  roster: readonly Eater[]
  heads: number | null
  viewerId: string | undefined
  busy: boolean
  error: string | undefined
  tally: (accountId: string) => string
  onClose: () => void
  onLead: (accountId: string | null) => void
  onStand: (role: 'cleanup' | 'helper', joining: boolean, accountId: string) => void
  onIdea: (idea: string) => void
  onEdit: (changes: MealUpdate) => void
  onAddIngredient: (line: MealIngredientCreateInput) => void
  onIngredientAmount: (id: string, amount: number | null) => void
  onRemoveIngredient: (id: string) => void
}) => {
  const phone = usePhone()
  const [renaming, setRenaming] = useState(false)
  const [label, setLabel] = useState(meal.label)
  const [idea, setIdea] = useTypedOver(meal.food_idea)

  return (
    <DreamPanel
      label={meal.label}
      error={error}
      page={phone}
      askBeforeClosing={renaming ? 'Throw this renaming away?' : undefined}
      onClose={onClose}
    >
      <h2>{meal.label}</h2>
      <p class="form-note">
        {meal.date} · {meal.at}
        {meal.kind === 'chore' && ' · no cooking'}
      </p>

      {renaming ? (
        <p class="row">
          <input
            type="text"
            maxLength={MAX_OPTION_LABEL}
            aria-label={`Name of ${meal.label}`}
            value={label}
            onInput={(inputEvent) => setLabel(inputEvent.currentTarget.value)}
          />
          <button
            type="button"
            disabled={busy || label.trim() === ''}
            onClick={() => {
              onEdit({ label: label.trim() })
              setRenaming(false)
            }}
          >
            Save
          </button>
          <button type="button" class="link-button" disabled={busy} onClick={() => setRenaming(false)}>
            Cancel
          </button>
        </p>
      ) : (
        <p class="row">
          <button
            type="button"
            class="link-button"
            disabled={busy}
            aria-label={`Rename ${meal.label}`}
            onClick={() => {
              setLabel(meal.label)
              setRenaming(true)
            }}
          >
            <Icon name="edit" /> Rename
          </button>
          <span class="form-note">Drag it in the grid to move it.</span>
        </p>
      )}

      <label class="field">
        <span>Food idea</span>
        <input
          type="text"
          maxLength={MAX_OPTION_LABEL}
          aria-label={`Food idea for ${meal.label}`}
          placeholder="What's cooking?"
          disabled={busy}
          value={idea ?? meal.food_idea}
          onInput={(inputEvent) => setIdea(inputEvent.currentTarget.value)}
          onBlur={() => {
            if (idea !== undefined && idea !== meal.food_idea) onIdea(idea)
          }}
        />
      </label>

      {(meal.kind !== 'chore' || meal.lead !== null) && (
        <>
          <h3>Meal lead</h3>
          <HelperStrip
            label={meal.label}
            people={meal.lead === null ? [] : [meal.lead]}
            max={1}
            candidates={attendees}
            shut={meal.kind === 'chore'}
            everyone={attendees}
            viewerId={viewerId}
            busy={busy}
            tally={tally}
            onAdd={onLead}
            onRemove={() => onLead(null)}
          />
        </>
      )}

      {(meal.kind !== 'chore' || meal.helpers.length > 0) && (
        <Crew
          meal={meal}
          role="helper"
          attendees={attendees}
          viewerId={viewerId}
          busy={busy}
          joinable={meal.kind !== 'chore'}
          tally={tally}
          onStand={onStand}
        />
      )}

      <Crew
        meal={meal}
        role="cleanup"
        attendees={attendees}
        viewerId={viewerId}
        busy={busy}
        joinable
        tally={tally}
        onStand={onStand}
      />

      {meal.kind !== 'chore' && (
        <Ingredients
          meal={meal}
          eventId={eventId}
          pantry={pantry}
          roster={roster}
          heads={heads}
          busy={busy}
          onServes={(serves) => onEdit({ serves })}
          onAdd={onAddIngredient}
          onAmount={onIngredientAmount}
          onRemove={onRemoveIngredient}
        />
      )}

      <p class="form-note">
        The whole plan is on <a href="/meals">Meals</a>.
      </p>
    </DreamPanel>
  )
}

const Crew = ({
  meal,
  role,
  attendees,
  viewerId,
  busy,
  joinable,
  tally,
  onStand,
}: {
  meal: Meal
  role: 'cleanup' | 'helper'
  attendees: readonly Person[]
  viewerId: string | undefined
  busy: boolean
  joinable: boolean
  tally: (accountId: string) => string
  onStand: (role: 'cleanup' | 'helper', joining: boolean, accountId: string) => void
}) => (
  <>
    <h3>{role === 'helper' ? 'Helping cook' : 'Washing up'}</h3>
    <HelperStrip
      label={`${role === 'helper' ? 'cooking' : 'cleanup'} at ${meal.label}`}
      people={role === 'helper' ? meal.helpers : meal.cleanup}
      candidates={attendees.filter((who) => role === 'cleanup' || who.account_id !== meal.lead?.account_id)}
      shut={!joinable}
      everyone={attendees}
      viewerId={viewerId}
      busy={busy}
      tally={tally}
      onAdd={(accountId) => onStand(role, true, accountId)}
      onRemove={(accountId) => onStand(role, false, accountId)}
    />
  </>
)
