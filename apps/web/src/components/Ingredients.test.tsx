import type { Eater, Meal, MealIngredient, PantryItem } from '@sage-burner/shared'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { IngredientsProps } from './Ingredients.tsx'

import { InstallationProvider } from '../installation.tsx'
import { Ingredients } from './Ingredients.tsx'

afterEach(cleanup)

const item = (over: Partial<PantryItem> = {}): PantryItem => ({
  id: 'p-1',
  kind: 'staple',
  name: 'Lemon',
  unit: 'pcs',
  note: '',
  places: [{ place_id: 'pl-1', name: 'Kitchen', spot: 'fridge' }],
  stock_level: 'some',
  stock_amount: 6,
  counted_by: null,
  counted_by_name: null,
  counted_at: null,
  need_more: null,
  counts: [],
  unchecked: false,
  withdrawn_at: null,
  created_at: '2026-07-01T00:00:00.000Z',
  allergies: [],
  ...over,
})

const PANTRY = [
  item(),
  item({ id: 'p-2', name: 'Lemon juice', unit: 'dl', stock_level: 'plenty', stock_amount: null }),
  item({ id: 'p-3', name: 'Rice, basmati', unit: 'kg', stock_level: null, stock_amount: null }),
  item({ id: 'p-4', name: 'Lemon pepper', unit: 'g', withdrawn_at: '2026-08-01T00:00:00.000Z' }),
]

const line = (over: Partial<MealIngredient> = {}): MealIngredient => ({
  id: 'i-1',
  pantry_item_id: 'p-3',
  name: 'Rice, basmati',
  unit: 'kg',
  amount: 1.2,
  pantry: {
    unchecked: false,
    unit: 'kg',
    places: [{ place_id: 'pl-2', name: 'Hallway', spot: 'bucket' }],
    stock_level: 'plenty',
    stock_amount: null,
    allergies: [],
  },
  ...over,
})

const aMeal = (over: Partial<Meal> = {}): Meal => ({
  id: 'm-1',
  event_id: 'e-1',
  date: '2026-08-01',
  at: '18:00',
  label: 'Dinner',
  kind: 'meal',
  food_idea: '',
  serves: 10,
  lead: null,
  helpers: [],
  cleanup: [],
  ingredients: [],
  ...over,
})

const show = (over: Partial<IngredientsProps> = {}, showsPantry = true) => {
  const props: IngredientsProps = {
    meal: aMeal(),
    eventId: 'e-1',
    pantry: PANTRY,
    roster: [],
    heads: 34,
    busy: false,
    onServes: () => undefined,
    onAdd: () => undefined,
    onAmount: () => undefined,
    onRemove: () => undefined,
    ...over,
  }

  const page = (now: IngredientsProps) => (
    <InstallationProvider showsPantry={showsPantry}>
      <Ingredients {...now} />
    </InstallationProvider>
  )
  const { rerender } = render(page(props))

  return { refresh: (now: Partial<IngredientsProps>) => rerender(page({ ...props, ...now })) }
}

const valueOf = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value

describe('how many the sitting feeds', () => {
  it('says what the shopping list will do with the number', () => {
    show()

    expect(screen.getByText(/scales it to the 34 who are here on Saturday 1/)).toBeTruthy()
  })

  it('says only “people” when nobody has said who is coming', () => {
    show({ heads: null })

    expect(screen.getByText(/scales it to the people who are here on Saturday 1/)).toBeTruthy()
  })

  it('saves a new number when the field is left', () => {
    const onServes = vi.fn()
    show({ onServes })

    const field = screen.getByLabelText('How many Dinner feeds')
    fireEvent.input(field, { target: { value: '20' } })
    fireEvent.blur(field)

    expect(onServes).toHaveBeenCalledWith(20)
  })

  it('saves nothing when the number is the one already there', () => {
    const onServes = vi.fn()
    show({ onServes })

    fireEvent.blur(screen.getByLabelText('How many Dinner feeds'))

    expect(onServes).not.toHaveBeenCalled()
  })

  it('follows a number that somebody else changed, and does not put the old one back', () => {
    const onServes = vi.fn()
    const { refresh } = show({ onServes })
    refresh({ meal: aMeal({ serves: 12 }) })

    expect(valueOf('How many Dinner feeds')).toBe('12')
    fireEvent.blur(screen.getByLabelText('How many Dinner feeds'))
    expect(onServes).not.toHaveBeenCalled()
  })
})

describe('the lines of a sitting', () => {
  it('marks a pantry pick, with where it lives and what is there', () => {
    show({ meal: aMeal({ ingredients: [line()] }) })

    expect(screen.getByText('pantry')).toBeTruthy()
    expect(screen.getByText('Hallway bucket · have plenty')).toBeTruthy()
  })

  it('marks a special buy, which has no place and no count', () => {
    show({
      meal: aMeal({
        ingredients: [line({ pantry_item_id: null, name: 'Saffron', unit: 'pcs', pantry: null })],
      }),
    })

    expect(screen.getByText('special buy')).toBeTruthy()
    expect(screen.queryByText(/have/)).toBeNull()
  })

  it('says what there is in the unit of the pantry, beside an amount in another', () => {
    const { pantry } = line()
    show({
      meal: aMeal({
        ingredients: [
          line({ unit: 'pkt', pantry: pantry && { ...pantry, stock_level: 'some', stock_amount: 2 } }),
        ],
      }),
    })

    expect(screen.getByText('Hallway bucket · have about 2 kg')).toBeTruthy()
    expect(screen.getByText('pkt')).toBeTruthy()
  })

  it('says “to taste” where no amount was written', () => {
    show({ meal: aMeal({ ingredients: [line({ amount: null })] }) })

    expect(screen.getByText('to taste')).toBeTruthy()
  })

  it('saves a changed amount when the field is left', () => {
    const onAmount = vi.fn()
    show({ meal: aMeal({ ingredients: [line()] }), onAmount })

    const field = screen.getByLabelText('Amount of Rice, basmati')
    fireEvent.input(field, { target: { value: '2' } })
    fireEvent.blur(field)

    expect(onAmount).toHaveBeenCalledWith('i-1', 2)
  })

  it('saves it on Enter too', () => {
    const onAmount = vi.fn()
    show({ meal: aMeal({ ingredients: [line()] }), onAmount })

    const field = screen.getByLabelText('Amount of Rice, basmati')
    field.focus()
    fireEvent.input(field, { target: { value: '3' } })
    fireEvent.keyDown(field, { key: 'Enter' })

    expect(onAmount).toHaveBeenCalledWith('i-1', 3)
  })

  it('takes an emptied amount as “to taste”', () => {
    const onAmount = vi.fn()
    show({ meal: aMeal({ ingredients: [line()] }), onAmount })

    const field = screen.getByLabelText('Amount of Rice, basmati')
    fireEvent.input(field, { target: { value: '' } })
    fireEvent.blur(field)

    expect(onAmount).toHaveBeenCalledWith('i-1', null)
  })

  it.each([
    ['the thing got another unit', { amount: 1200, unit: 'g' }, '1200'],
    ['somebody else changed it', { amount: 3 }, '3'],
    ['it is to taste now', { amount: null }, ''],
  ])('follows the line when %s, and does not put the old amount back', (_why, now, value) => {
    const onAmount = vi.fn()
    const { refresh } = show({ meal: aMeal({ ingredients: [line()] }), onAmount })
    refresh({ meal: aMeal({ ingredients: [line(now)] }) })

    expect(valueOf('Amount of Rice, basmati')).toBe(value)
    fireEvent.blur(screen.getByLabelText('Amount of Rice, basmati'))
    expect(onAmount).not.toHaveBeenCalled()
  })

  it('lets go of what was typed when the unit changes meanwhile, since it was typed in the old one', async () => {
    const onAmount = vi.fn()
    const { refresh } = show({ meal: aMeal({ ingredients: [line()] }), onAmount })
    fireEvent.input(screen.getByLabelText('Amount of Rice, basmati'), { target: { value: '2' } })
    refresh({ meal: aMeal({ ingredients: [line({ unit: 'jars' })] }) })

    await waitFor(() => expect(valueOf('Amount of Rice, basmati')).toBe('1.2'))
    fireEvent.blur(screen.getByLabelText('Amount of Rice, basmati'))
    expect(onAmount).not.toHaveBeenCalled()
  })

  it('keeps what is being typed while the page is read again and the line is as it was', () => {
    const onAmount = vi.fn()
    const { refresh } = show({ meal: aMeal({ ingredients: [line()] }), onAmount })
    fireEvent.input(screen.getByLabelText('Amount of Rice, basmati'), { target: { value: '2' } })
    refresh({ meal: aMeal({ ingredients: [line()] }) })

    expect(valueOf('Amount of Rice, basmati')).toBe('2')
    fireEvent.blur(screen.getByLabelText('Amount of Rice, basmati'))
    expect(onAmount).toHaveBeenCalledWith('i-1', 2)
  })

  it('saves nothing for an amount nobody changed, or one that is not a number', () => {
    const onAmount = vi.fn()
    show({ meal: aMeal({ ingredients: [line()] }), onAmount })

    const field = screen.getByLabelText('Amount of Rice, basmati')
    fireEvent.blur(field)
    fireEvent.input(field, { target: { value: 'a lot' } })
    fireEvent.blur(field)

    expect(onAmount).not.toHaveBeenCalled()
  })

  it('takes a line off', () => {
    const onRemove = vi.fn()
    show({ meal: aMeal({ ingredients: [line()] }), onRemove })

    fireEvent.click(screen.getByLabelText('Remove Rice, basmati'))

    expect(onRemove).toHaveBeenCalledWith('i-1')
  })
})

describe('adding a line', () => {
  const type = (what: string) => {
    const field = screen.getByLabelText('Add an ingredient to Dinner')
    fireEvent.input(field, { target: { value: what } })

    return field
  }

  it('shows nothing until something is typed', () => {
    show()

    expect(screen.queryByText(/as written/)).toBeNull()
  })

  it('filters the pantry, leaving out what was taken off the list', () => {
    show()
    type('lem')

    expect(screen.getByText('Lemon')).toBeTruthy()
    expect(screen.getByText('Lemon juice')).toBeTruthy()
    expect(screen.queryByText('Lemon pepper')).toBeNull()
  })

  it('offers what is there and where it lives', () => {
    show()
    type('lem')

    expect(screen.getByText('Kitchen fridge · have about 6 pcs')).toBeTruthy()
  })

  it('always offers the words as written, whatever matched', () => {
    show()
    type('lem')

    expect(screen.getByText('Use “lem” as written')).toBeTruthy()
  })

  it('picks a pantry row with the arrow keys and Enter, then asks only for the amount', () => {
    const onAdd = vi.fn()
    show({ onAdd })
    const field = type('lem')

    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(field, { key: 'Enter' })

    fireEvent.input(screen.getByLabelText('Amount of Lemon juice'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAdd).toHaveBeenCalledWith({ pantry_item_id: 'p-2', amount: 2 })
  })

  it('picks nothing on Enter in an empty box, since nothing was asked for', () => {
    const onAdd = vi.fn()
    show({ onAdd })
    const field = type('')

    fireEvent.keyDown(field, { key: 'Enter' })

    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('comes back up the list with the arrow keys', () => {
    const onAdd = vi.fn()
    show({ onAdd })
    const field = type('lem')

    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(field, { key: 'ArrowUp' })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAdd).toHaveBeenCalledWith({ pantry_item_id: 'p-1', amount: null })
  })

  it('takes the words as written as a special buy, which asks for a unit as well', () => {
    const onAdd = vi.fn()
    show({ onAdd })
    type('Saffron, 1 g sachets')

    fireEvent.click(screen.getByRole('button', { name: /as written/ }))
    fireEvent.input(screen.getByLabelText('Unit for Saffron, 1 g sachets'), { target: { value: 'pcs' } })
    fireEvent.input(screen.getByLabelText('Amount of Saffron, 1 g sachets'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAdd).toHaveBeenCalledWith({ name: 'Saffron, 1 g sachets', unit: 'pcs', amount: 2 })
  })

  it('takes the words as written when nothing in the pantry matches', () => {
    const onAdd = vi.fn()
    show({ onAdd })
    const field = type('Kombu')

    fireEvent.keyDown(field, { key: 'Enter' })

    expect(screen.getByLabelText('Unit for Kombu')).toBeTruthy()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('will not add a special buy with no unit', () => {
    show()
    type('Kombu')

    fireEvent.click(screen.getByRole('button', { name: /as written/ }))
    fireEvent.input(screen.getByLabelText('Unit for Kombu'), { target: { value: ' ' } })

    expect(screen.getByRole('button', { name: 'Add' }).getAttribute('disabled')).not.toBeNull()
  })

  it('will not add an amount that is not a number', () => {
    show()
    type('lem')

    fireEvent.click(screen.getByRole('button', { name: /as written/ }))
    fireEvent.input(screen.getByLabelText('Amount of lem'), { target: { value: 'some' } })

    expect(screen.getByRole('button', { name: 'Add' }).getAttribute('disabled')).not.toBeNull()
  })

  it('gives up on the whole thing', () => {
    show()
    type('lem')

    fireEvent.click(screen.getByRole('button', { name: /as written/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByLabelText('Add an ingredient to Dinner')).toBeTruthy()
  })
})

const NUTS = { id: 'al-1', label: 'Nuts' }
const GLUTEN = { id: 'al-2', label: 'Gluten' }

const eater = (over: Partial<Eater> = {}): Eater => ({
  account_id: 'a-1',
  name: 'Anna L',
  waiting: false,
  arrival_date: null,
  departure_date: null,
  allergy_item_ids: [],
  allergies_notes: '',
  ...over,
})

const cashew = (over: Partial<MealIngredient> = {}) =>
  line({
    id: 'i-9',
    pantry_item_id: 'p-9',
    name: 'Cashew',
    unit: 'g',
    amount: 200,
    pantry: {
      unchecked: false,
      unit: 'kg',
      places: [{ place_id: 'pl-2', name: 'Hallway', spot: 'bucket' }],
      stock_level: null,
      stock_amount: null,
      allergies: [NUTS],
    },
    ...over,
  })

describe('who among the people there cannot eat a line', () => {
  it("says how many of the day's headcount, and names them", () => {
    show({
      meal: aMeal({ ingredients: [cashew()] }),
      roster: [
        eater({ allergy_item_ids: ['al-1'] }),
        eater({ account_id: 'a-2', name: 'Bo K', allergy_item_ids: ['al-1'] }),
        eater({ account_id: 'a-3', name: 'Cilla Y' }),
      ],
    })

    expect(screen.getByText(/2 of the 34 here on Saturday 1 cannot eat this/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Anna L' }).getAttribute('href')).toBe('/members/a-1')
    expect(screen.getByRole('link', { name: 'Bo K' })).toBeTruthy()
  })

  it('says nothing about a line the pantry carries no tag for', () => {
    show({
      meal: aMeal({ ingredients: [line()] }),
      roster: [eater({ allergy_item_ids: ['al-1'] })],
    })

    expect(screen.queryByText(/cannot eat this/)).toBeNull()
  })

  it('says nothing under an untagged line about what somebody wrote under Other', () => {
    show({
      meal: aMeal({ ingredients: [line()] }),
      roster: [eater({ allergies_notes: 'red lentils make me ill' })],
    })

    expect(screen.queryByText(/wrote something under Other/)).toBeNull()
  })

  it('leaves out somebody whose stay misses the day', () => {
    show({
      meal: aMeal({ ingredients: [cashew()] }),
      roster: [eater({ allergy_item_ids: ['al-1'], departure_date: '2026-07-31' })],
    })

    expect(screen.queryByText(/cannot eat this/)).toBeNull()
  })

  it('counts what somebody wrote under Other without reading it, and links to the roster', () => {
    show({
      meal: aMeal({ ingredients: [cashew()] }),
      roster: [eater({ allergies_notes: 'red lentils make me ill' })],
    })

    expect(screen.getByText(/1 more wrote something under Other/)).toBeTruthy()
    expect(screen.queryByText(/red lentils/)).toBeNull()
    expect(screen.getByRole('link', { name: 'see the roster' }).getAttribute('href')).toBe(
      '/members?burn=e-1',
    )
  })

  it('says nothing at all when nobody there is concerned', () => {
    show({ meal: aMeal({ ingredients: [cashew()] }), roster: [eater()] })

    expect(screen.queryByText(/cannot eat this/)).toBeNull()
    expect(screen.queryByText(/under Other/)).toBeNull()
  })

  it('shows the tags beside a match in the picker, so the nudge is towards the thing without them', () => {
    show({
      pantry: [
        item({ id: 'p-9', name: 'Cashew', allergies: [NUTS, GLUTEN] }),
        item({ id: 'p-10', name: 'Cashew-free spread' }),
      ],
    })

    fireEvent.input(screen.getByLabelText('Add an ingredient to Dinner'), {
      target: { value: 'cashew' },
    })

    expect(screen.getByText('Nuts')).toBeTruthy()
    expect(screen.getByText('Gluten')).toBeTruthy()
  })
})

describe('what the pantry says about a thing while an amount is being typed', () => {
  const DRY = 'Dry weight. 0.09 kg becomes ca 2.5 dl/230 g'

  const beans = item({ id: 'p-9', name: 'Beans, black', unit: 'kg', note: DRY })

  it('shows the note of the match under the cursor, before it is even taken', () => {
    show({ pantry: [beans, item({ id: 'p-10', name: 'Beans, white' })] })

    fireEvent.input(screen.getByLabelText('Add an ingredient to Dinner'), { target: { value: 'beans' } })

    expect(screen.getByText(DRY)).toBeTruthy()
  })

  it('keeps showing it beside the amount box once the thing is taken', () => {
    show({ pantry: [beans] })

    fireEvent.input(screen.getByLabelText('Add an ingredient to Dinner'), { target: { value: 'beans' } })
    fireEvent.click(screen.getByRole('button', { name: /Beans, black/ }))

    expect(screen.getByLabelText('Amount of Beans, black')).toBeTruthy()
    expect(screen.getByText(DRY)).toBeTruthy()
  })

  it('says nothing about a thing that carries no note', () => {
    show({ pantry: [item({ id: 'p-10', name: 'Beans, white' })] })

    fireEvent.input(screen.getByLabelText('Add an ingredient to Dinner'), { target: { value: 'beans' } })
    fireEvent.click(screen.getByRole('button', { name: /Beans, white/ }))

    expect(screen.queryByText(DRY)).toBeNull()
  })

  it('carries it behind the icon on a line already written, and on no other line', () => {
    show({
      pantry: [beans],
      meal: aMeal({
        ingredients: [
          line({ id: 'i-9', pantry_item_id: 'p-9', name: 'Beans, black', unit: 'kg' }),
          line({ id: 'i-10', pantry_item_id: null, name: 'Saffron', unit: 'g', pantry: null }),
        ],
      }),
    })

    expect(screen.getByLabelText('About Beans, black')).toBeTruthy()
    expect(screen.getByText(DRY)).toBeTruthy()
    expect(screen.queryByLabelText('About Saffron')).toBeNull()
  })
})

describe('while nobody can count the pantry', () => {
  it('says neither how much there is nor where, on a line or in the picker', () => {
    show({ meal: aMeal({ ingredients: [line()] }) }, false)

    expect(screen.getByText('Rice, basmati')).toBeTruthy()
    expect(screen.queryByText(/Hallway bucket/)).toBeNull()
    expect(screen.queryByText(/scales it to/)).toBeNull()

    fireEvent.input(screen.getByLabelText('Add an ingredient to Dinner'), { target: { value: 'lemon' } })

    expect(screen.getByRole('button', { name: /^Lemon juice/ })).toBeTruthy()
    expect(screen.queryByText(/have plenty/)).toBeNull()
  })

  it('says that nobody has looked at what it contains, where it is used and where it is chosen', () => {
    const { pantry } = line()
    show({
      meal: aMeal({ ingredients: [line({ pantry: pantry && { ...pantry, unchecked: true } })] }),
      pantry: [item({ unchecked: true })],
    })
    const said = 'New from Grotti: allergies are not checked'
    expect(screen.getAllByText(said)).toHaveLength(1)

    fireEvent.input(screen.getByLabelText('Add an ingredient to Dinner'), { target: { value: 'lemon' } })

    expect(screen.getByRole('button', { name: /^Lemon pcs.*not checked/ })).toBeTruthy()
  })

  it('goes on warning about who cannot eat it', () => {
    show(
      {
        meal: aMeal({
          ingredients: [
            line({
              pantry: {
                unchecked: false,
                unit: 'kg',
                places: [],
                stock_level: null,
                stock_amount: null,
                allergies: [{ id: 'al-1', label: 'Rice' }],
              },
            }),
          ],
        }),
        roster: [
          {
            account_id: 'a-1',
            name: 'Ada',
            waiting: false,
            arrival_date: null,
            departure_date: null,
            allergy_item_ids: ['al-1'],
            allergies_notes: null,
          },
        ],
      },
      false,
    )

    expect(screen.getByText(/1 of the 34 here on Saturday 1 cannot eat this/)).toBeTruthy()
  })
})
