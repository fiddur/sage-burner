import type {
  EventPantryItem,
  Meal,
  MealIngredient,
  MemberRosterEntry,
  MyBurn,
  PantryPlace,
  ShoppingItem,
  ShoppingList,
} from '@sage-burner/shared'

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Viewer } from '../viewer.tsx'
import type { ShoppingApi } from './Shopping.tsx'

import { apiError } from '../api/client.ts'
import { BurnProvider } from '../burn.tsx'
import { startingWith } from '../components/GrottiList.tsx'
import { InstallationProvider } from '../installation.tsx'
import { onADesktop, onAPhone } from '../testing/viewport.ts'
import { ViewerProvider } from '../viewer.tsx'
import { Shopping } from './Shopping.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const MEMBER: Viewer = {
  status: 'signed-in',
  account: { id: 'a-1', name: 'Ada', avatar: null, roles: ['member'] },
}

const ADMIN: Viewer = {
  status: 'signed-in',
  account: { id: 'a-2', name: 'Bo', avatar: null, roles: ['admin', 'member'] },
}

const PLACES: PantryPlace[] = [
  { id: 'pl-1', order: 0, name: 'Kitchen' },
  { id: 'pl-2', order: 1, name: 'Hallway' },
]

const BURN: MyBurn = {
  event: {
    id: 'e-1',
    name: 'Summer burn',
    slug: 'summer',
    start_date: '2026-08-01',
    end_date: '2026-08-03',
    start_time: '00:00',
    end_time: '23:59',
  },
  attendance: null,
}

const thing = (over: Partial<EventPantryItem> = {}): EventPantryItem => ({
  id: 'p-1',
  kind: 'breakfast',
  name: 'Oatmeal',
  unit: 'kg',
  note: '',
  places: [{ place_id: 'pl-2', name: 'Hallway', spot: 'left white box' }],
  stock_level: null,
  stock_amount: null,
  counted_by: null,
  counted_by_name: null,
  counted_at: null,
  need_more: null,
  counts: [],
  unchecked: false,
  withdrawn_at: null,
  created_at: '2026-07-01T00:00:00.000Z',
  allergies: [],
  hearts: { count: 14, people: [], mine: true },
  bought: null,
  ...over,
})

const ITEMS: EventPantryItem[] = [
  thing(),
  thing({
    id: 'p-2',
    name: 'Rice',
    places: [],
    stock_level: 'plenty',
    hearts: { count: 2, people: [], mine: false },
  }),
  thing({
    id: 'p-3',
    name: 'Candles, tea lights',
    kind: 'household',
    places: [],
    hearts: { count: 5, people: [], mine: false },
    bought: { by: 'a-2', by_name: 'Bo', at: '2026-07-30T09:00:00.000Z' },
  }),
  thing({
    id: 'p-4',
    name: 'Lentils, red',
    kind: 'staple',
    places: [{ place_id: 'pl-2', name: 'Hallway', spot: 'bucket' }],
    hearts: { count: 0, people: [], mine: false },
  }),
]

const line = (over: Partial<MealIngredient> = {}): MealIngredient => ({
  id: 'i-1',
  pantry_item_id: 'p-4',
  name: 'Lentils, red',
  unit: 'kg',
  amount: 1,
  bought: null,
  pantry: {
    unchecked: false,
    places: [{ place_id: 'pl-2', name: 'Hallway', spot: 'bucket' }],
    stock_level: null,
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
  lead: { account_id: 'a-1', name: 'Ada' },
  helpers: [],
  cleanup: [],
  ingredients: [line()],
  ...over,
})

const staying = (over: Partial<MemberRosterEntry> = {}): MemberRosterEntry => ({
  id: 'at-1',
  event_id: 'e-1',
  account_id: 'a-1',
  joined_at: '2026-06-01T00:00:00.000Z',
  arrival_date: null,
  departure_date: null,
  lodging_option_id: null,
  helping_option_ids: [],
  helping_other: null,
  notes: null,
  payment_status: 'paid',
  name: 'Ada',
  avatar: null,
  contact: null,
  allergies_notes: null,
  allergy_items: [],
  allergy_item_ids: [],
  lodging: null,
  helping: null,
  waiting: false,
  ...over,
})

const TWENTY = Array.from({ length: 20 }, (_, at) =>
  staying({
    id: `at-${at}`,
    account_id: `a-${at}`,
    joined_at: `2026-06-01T00:00:${String(at).padStart(2, '0')}.000Z`,
  }),
)

const stub = (
  over: Partial<ShoppingApi> = {},
  items: EventPantryItem[] = ITEMS,
  meals: Meal[] = [aMeal()],
  entries: MemberRosterEntry[] = TWENTY,
): ShoppingApi => ({
  getEventPantry: () => Promise.resolve({ items }),
  getMeals: () => Promise.resolve({ intro_markdown: '', slots: [], meals }),
  getMembers: () =>
    Promise.resolve({
      event: {
        id: 'e-1',
        name: 'Summer burn',
        member_cap: 42,
        payment_info_markdown: '',
        transfer_info_markdown: '',
      },
      entries,
    }),
  getShoppingList: () => Promise.resolve({ list: null, buying_for: null }),
  getPantryPlaces: () => Promise.resolve({ places: PLACES }),
  setBuyingFor: () => Promise.reject(new Error('setBuyingFor is not stubbed here')),
  tickShoppingItem: () => Promise.reject(new Error('tickShoppingItem is not stubbed here')),
  untickShoppingItem: () => Promise.reject(new Error('untickShoppingItem is not stubbed here')),
  clearShopping: () => Promise.reject(new Error('clearShopping is not stubbed here')),
  putShoppingAway: () => Promise.reject(new Error('putShoppingAway is not stubbed here')),
  markPantryBought: () => Promise.reject(new Error('markPantryBought is not stubbed here')),
  unmarkPantryBought: () => Promise.reject(new Error('unmarkPantryBought is not stubbed here')),
  markIngredientBought: () => Promise.reject(new Error('markIngredientBought is not stubbed here')),
  unmarkIngredientBought: () => Promise.reject(new Error('unmarkIngredientBought is not stubbed here')),
  ...over,
})

const renderPage = (
  api: ShoppingApi,
  burn: MyBurn | null = BURN,
  viewer: Viewer = MEMBER,
  showsPantry = true,
) =>
  render(
    <ViewerProvider viewer={viewer}>
      <BurnProvider
        value={{ status: 'ready', burns: burn === null ? [] : [burn], selected: burn ?? undefined }}
      >
        <InstallationProvider showsPantry={showsPantry}>
          <Shopping api={api} />
        </InstallationProvider>
      </BurnProvider>
    </ViewerProvider>,
  )

describe('the shopping list on a phone', () => {
  it('scales what a sitting asks for to the people there that day', async () => {
    onAPhone()
    renderPage(stub())

    expect(await screen.findByText('Lentils, red')).toBeTruthy()
    expect(screen.getByText('2 kg')).toBeTruthy()
    expect(screen.getByText('Sat 1 Dinner 2 kg · Ada')).toBeTruthy()
  })

  it('lists what is hearted with how many want it, what is in the house and where', async () => {
    onAPhone()
    renderPage(stub())

    expect(await screen.findByText('Oatmeal')).toBeTruthy()
    expect(screen.getByText('not counted · Hallway left white box')).toBeTruthy()
    expect(screen.getByText('14 want it')).toBeTruthy()
  })

  it('folds away what there is enough of, and unfolds it when asked', async () => {
    onAPhone()
    renderPage(stub())

    await screen.findByText('Oatmeal')
    expect(screen.queryByText('Rice')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show the 1 thing there is enough of' }))

    expect(screen.getByText('Rice')).toBeTruthy()
  })

  it('keeps the bought ones apart, with who bought them', async () => {
    onAPhone()
    renderPage(stub())

    await screen.findByText('Oatmeal')

    expect(screen.getByRole('heading', { name: 'Bought' })).toBeTruthy()
    expect(screen.getByText(/^Bo · /)).toBeTruthy()
  })

  it('ticks a pantry thing off in the shop', async () => {
    onAPhone()
    const markPantryBought = vi.fn<ShoppingApi['markPantryBought']>(() => Promise.resolve(undefined))
    renderPage(stub({ markPantryBought }))

    fireEvent.click(await screen.findByLabelText('Bought Oatmeal'))

    await waitFor(() => expect(markPantryBought).toHaveBeenCalledWith('e-1', 'p-1'))
  })

  it('unticks one, which puts it back on the list', async () => {
    onAPhone()
    const unmarkPantryBought = vi.fn<ShoppingApi['unmarkPantryBought']>(() => Promise.resolve(undefined))
    renderPage(stub({ unmarkPantryBought }))

    fireEvent.click(await screen.findByLabelText('Bought Candles, tea lights'))

    await waitFor(() => expect(unmarkPantryBought).toHaveBeenCalledWith('e-1', 'p-3'))
  })
})

describe('what the pantry itself asked for', () => {
  const ASKED = { by: 'a-9', by_name: 'Cleo', at: '2026-09-17T08:00:00.000Z' }

  it('lists a thing nobody hearted and nobody cooks with, saying who asked', async () => {
    onAPhone()
    renderPage(
      stub(
        {},
        [
          thing({
            id: 'p-5',
            name: 'Rice, long',
            hearts: { count: 0, people: [], mine: false },
            need_more: ASKED,
          }),
        ],
        [],
      ),
    )

    expect(await screen.findByText('Rice, long')).toBeTruthy()
    expect(screen.getByText('the pantry says: need more')).toBeTruthy()
  })

  it('keeps a plentiful thing on the list rather than folding it away', async () => {
    onAPhone()
    renderPage(
      stub(
        {},
        [
          thing({
            id: 'p-5',
            name: 'Rice, long',
            stock_level: 'plenty',
            hearts: { count: 0, people: [], mine: false },
            need_more: ASKED,
          }),
        ],
        [],
      ),
    )

    expect(await screen.findByText('Rice, long')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /there is enough of/u })).toBeNull()
  })

  it('folds the same plentiful thing away once nobody is asking', async () => {
    onAPhone()
    renderPage(
      stub(
        {},
        [
          thing({
            id: 'p-5',
            name: 'Rice, long',
            stock_level: 'plenty',
            hearts: { count: 1, people: [], mine: false },
          }),
        ],
        [],
      ),
    )

    expect(await screen.findByRole('button', { name: 'Show the 1 thing there is enough of' })).toBeTruthy()
    expect(screen.queryByText('Rice, long')).toBeNull()
  })

  it('answers the ask by ticking it bought, which is the route that clears it', async () => {
    onAPhone()
    const markPantryBought = vi.fn<ShoppingApi['markPantryBought']>(() => Promise.resolve(undefined))
    renderPage(
      stub(
        { markPantryBought },
        [
          thing({
            id: 'p-5',
            name: 'Rice, long',
            hearts: { count: 0, people: [], mine: false },
            need_more: ASKED,
          }),
        ],
        [],
      ),
    )

    fireEvent.click(await screen.findByLabelText('Bought Rice, long'))

    await waitFor(() => expect(markPantryBought).toHaveBeenCalledWith('e-1', 'p-5'))
  })
})

describe('what a cook asked for that the pantry does not stock', () => {
  const special = [
    aMeal({
      ingredients: [
        line({ id: 'i-2', pantry_item_id: null, name: 'Saffron', unit: 'pcs', amount: 1, pantry: null }),
      ],
    }),
    aMeal({
      id: 'm-2',
      date: '2026-08-02',
      label: 'Lunch',
      ingredients: [
        line({ id: 'i-3', pantry_item_id: null, name: 'saffron', unit: 'pcs', amount: 1, pantry: null }),
      ],
    }),
  ]

  it('lists it apart from the pantry, as the cook wrote it', async () => {
    onAPhone()
    renderPage(stub({}, ITEMS, special))

    expect(await screen.findByRole('heading', { name: 'Special for a meal' })).toBeTruthy()
    expect(screen.getByText('Saffron')).toBeTruthy()
  })

  it('ticks every line of the group off at once', async () => {
    onAPhone()
    const markIngredientBought = vi.fn<ShoppingApi['markIngredientBought']>(() => Promise.resolve(undefined))
    renderPage(stub({ markIngredientBought }, ITEMS, special))

    fireEvent.click(await screen.findByLabelText('Bought Saffron'))

    await waitFor(() => expect(markIngredientBought).toHaveBeenCalledTimes(2))
    expect(markIngredientBought.mock.calls).toEqual([['i-2'], ['i-3']])
  })
})

describe('buying for a number of your own', () => {
  it('replaces the headcount for every sitting', async () => {
    onAPhone()
    renderPage(stub())

    expect(await screen.findByText('2 kg')).toBeTruthy()

    fireEvent.input(screen.getByLabelText('Buying for how many people'), { target: { value: '40' } })

    expect(screen.getByText('4 kg')).toBeTruthy()
  })

  it('says how many have a place and how many are there each day', async () => {
    onAPhone()
    renderPage(stub())

    expect(await screen.findByText(/20 have a place; 20 here on Saturday 1\./)).toBeTruthy()
  })
})

describe('the shopping list on a wide screen', () => {
  it('lays the same list out as a table, with what is needed beside what to buy', async () => {
    onADesktop()
    renderPage(stub())

    expect(await screen.findByRole('rowheader', { name: 'Lentils, red' })).toBeTruthy()
    expect(screen.getAllByRole('columnheader', { name: 'Buy' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('cell', { name: '2 kg' })).toHaveLength(2)
  })

  it.each([
    ['in the asked-for cell of the table', onADesktop],
    ['on the row on a phone', onAPhone],
  ])('warns %s when somebody coming cannot eat the thing', async (_where, on) => {
    on()
    renderPage(
      stub(
        {},
        [thing({ id: 'p-4', name: 'Lentils, red', allergies: [{ id: 'al-1', label: 'Lentils' }] })],
        [aMeal()],
        [staying({ allergy_item_ids: ['al-1'] }), staying({ id: 'at-2', account_id: 'a-2' })],
      ),
    )

    expect(await screen.findByText('1 cannot eat this')).toBeTruthy()
  })

  it('says nothing in that cell about a thing nobody is tagged against', async () => {
    onADesktop()
    renderPage(stub({}, ITEMS, [aMeal()], [staying({ allergy_item_ids: ['al-1'] })]))

    await screen.findByRole('rowheader', { name: 'Lentils, red' })

    expect(screen.queryByText(/cannot eat this/)).toBeNull()
  })

  it('has no table on a phone', async () => {
    onAPhone()
    renderPage(stub())

    await screen.findByText('Oatmeal')

    expect(screen.queryAllByRole('columnheader', { name: 'Buy' })).toEqual([])
  })
})

describe('the list as text', () => {
  it('carries the amounts', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    onAPhone()
    renderPage(stub())

    fireEvent.click(await screen.findByRole('button', { name: 'Copy as text' }))

    expect(writeText).toHaveBeenCalledWith(
      '- Lentils, red · 2 kg · Sat 1 Dinner 2 kg · Ada · Hallway bucket\n' +
        '- Oatmeal · 14 want it · Hallway left white box',
    )
  })
})

describe('with nothing to shop for', () => {
  it('says what fills the list', async () => {
    onAPhone()
    renderPage(stub({}, [], []))

    expect(await screen.findByText(/Nothing is waiting to be bought/)).toBeTruthy()
  })

  it('has nothing to shop for with no burn chosen', async () => {
    onAPhone()
    renderPage(stub(), null)

    expect(await screen.findByText(/there is nothing to shop for/)).toBeTruthy()
  })
})

describe('keeping the number of people', () => {
  const said = () => screen.findByLabelText('Buying for how many people')

  it('starts from what was saved', async () => {
    onAPhone()
    renderPage(stub({ getShoppingList: () => Promise.resolve({ list: null, buying_for: 40 }) }))

    expect(await said()).toHaveProperty('value', '40')
    expect(screen.getByText('4 kg')).toBeTruthy()
  })

  it('saves when the field is left, not on every key', async () => {
    onAPhone()
    const setBuyingFor = vi.fn<ShoppingApi['setBuyingFor']>(() =>
      Promise.resolve({ list: null, buying_for: 40 }),
    )
    renderPage(stub({ setBuyingFor }))

    const field = await said()
    fireEvent.input(field, { target: { value: '4' } })
    fireEvent.input(field, { target: { value: '40' } })
    expect(setBuyingFor).not.toHaveBeenCalled()

    fireEvent.blur(field)

    await waitFor(() => expect(setBuyingFor.mock.calls).toEqual([['e-1', { buying_for: 40 }]]))
  })

  it('takes the number away when the field is emptied', async () => {
    onAPhone()
    const setBuyingFor = vi.fn<ShoppingApi['setBuyingFor']>(() =>
      Promise.resolve({ list: null, buying_for: null }),
    )
    renderPage(stub({ setBuyingFor, getShoppingList: () => Promise.resolve({ list: null, buying_for: 40 }) }))

    const field = await said()
    fireEvent.input(field, { target: { value: '' } })
    fireEvent.blur(field)

    await waitFor(() => expect(setBuyingFor).toHaveBeenCalledWith('e-1', { buying_for: null }))
  })

  it('saves neither what it already is nor what is no number of people', async () => {
    onAPhone()
    const setBuyingFor = vi.fn<ShoppingApi['setBuyingFor']>()
    renderPage(stub({ setBuyingFor, getShoppingList: () => Promise.resolve({ list: null, buying_for: 40 }) }))

    const field = await said()
    for (const typed of ['40', '0', '1001']) {
      fireEvent.input(field, { target: { value: typed } })
      fireEvent.blur(field)
    }

    expect(setBuyingFor).not.toHaveBeenCalled()
    expect(field).toHaveProperty('value', '40')
  })

  it('does not take what a browser cannot read as a number for an emptied field', async () => {
    onAPhone()
    const setBuyingFor = vi.fn<ShoppingApi['setBuyingFor']>()
    renderPage(stub({ setBuyingFor, getShoppingList: () => Promise.resolve({ list: null, buying_for: 40 }) }))

    const field = await said()
    Object.defineProperty(field, 'validity', { value: { badInput: true } })
    fireEvent.input(field, { target: { value: '' } })
    fireEvent.blur(field)

    expect(setBuyingFor).not.toHaveBeenCalled()
    await waitFor(() => expect(field).toHaveProperty('value', '40'))
  })
})

describe('while the pantry is hidden', () => {
  it('says that Grotti is not connected, and loads nothing', () => {
    const getEventPantry = vi.fn<ShoppingApi['getEventPantry']>()
    const getShoppingList = vi.fn<ShoppingApi['getShoppingList']>()
    renderPage(stub({ getEventPantry, getShoppingList }), BURN, MEMBER, false)

    expect(screen.getByText(/come from Grotti, which is not connected yet/)).toBeTruthy()
    expect(getEventPantry).not.toHaveBeenCalled()
    expect(getShoppingList).not.toHaveBeenCalled()
  })
})

describe('a burn without a list in Grotti', () => {
  it('tells an admin where to choose one, below nothing else than the list as it was', async () => {
    onAPhone()
    renderPage(stub(), BURN, ADMIN)

    const link = await screen.findByRole('link', { name: 'Choose one under Organise → Grotti' })

    expect(link.getAttribute('href')).toBe('/admin/grotti')
    expect(screen.getByRole('heading', { name: 'From the pantry' })).toBeTruthy()
  })

  it('leaves a member alone with that', async () => {
    onAPhone()
    renderPage(stub())

    expect(await screen.findByRole('heading', { name: 'From the pantry' })).toBeTruthy()
    expect(screen.queryByText(/no shopping list in Grotti/)).toBeNull()
  })
})

describe('a list kept in Grotti', () => {
  const wanted = (over: Partial<ShoppingItem> = {}): ShoppingItem => ({
    id: 'g-1',
    name: 'Oatmeal',
    pantry_item_id: 'p-1',
    reasons: [
      { kind: 'need', label: 'Sat 1 Dinner: Soup', amount: 3, unit: 'kg', by_name: null },
      { kind: 'added', label: null, amount: null, unit: 'pcs', by_name: 'Kim' },
    ],
    needed: [{ amount: 3, unit: 'kg' }],
    to_buy: [{ amount: 2, unit: 'kg' }],
    bought: [],
    enough: false,
    kept: false,
    ticked: null,
    ...over,
  })

  const CARTED_SALT = wanted({
    id: 'g-3',
    name: 'Salt',
    ticked: { by_name: 'Kim', at: '2026-07-31T10:00:00.000Z' },
  })
  const CARTED_SAFFRON = wanted({
    id: 'g-4',
    name: 'Saffron',
    pantry_item_id: null,
    to_buy: [],
    needed: [{ amount: 1, unit: 'pkt' }],
    ticked: { by_name: 'Ada', at: '2026-07-31T10:05:00.000Z' },
  })
  const CARTED = [CARTED_SALT, CARTED_SAFFRON]
  const PUT_AWAY = { by_name: 'Kim', at: '2026-07-31T10:07:00.000Z' }
  const SALT_THERE = { ...CARTED_SALT, kept: true, put_away: PUT_AWAY }
  const SAFFRON_THERE = { ...CARTED_SAFFRON, kept: true, put_away: PUT_AWAY }

  const listed = (over: Partial<ShoppingList> = {}): ShoppingList => ({
    name: 'Summer shopping',
    url: 'https://grotti.example.org/lists/l-1',
    read_at: '2026-07-31T10:10:00.000Z',
    trouble: null,
    gone: false,
    seen: 41,
    items: [
      wanted(),
      wanted({ id: 'g-2', name: 'Rice', pantry_item_id: 'p-2', enough: true, to_buy: [] }),
      ...CARTED,
    ],
    ticked_before: [],
    ...over,
  })

  const withList = (list: Partial<ShoppingList> = {}, over: Partial<ShoppingApi> = {}) =>
    stub({ getShoppingList: () => Promise.resolve({ list: listed(list), buying_for: null }), ...over })

  it('is what the page shows, with its name and a link to it', async () => {
    onAPhone()
    renderPage(withList())

    expect(await screen.findByText('Summer shopping')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open in Grotti' }).getAttribute('href')).toBe(
      'https://grotti.example.org/lists/l-1',
    )
    expect(screen.queryByRole('heading', { name: 'From the pantry' })).toBeNull()
    expect(screen.queryByText(/This is how it was/)).toBeNull()
  })

  it('says what to buy, what is needed, what is at home, where, and why', async () => {
    onAPhone()
    renderPage(withList({ items: [wanted()] }))

    expect(await screen.findByText('2 kg')).toBeTruthy()
    expect(screen.getByText('3 kg needed · not counted · Hallway left white box')).toBeTruthy()
    expect(screen.getByText('Sat 1 Dinner: Soup 3 kg · added by Kim')).toBeTruthy()
  })

  it('says what is bought already, and that somebody took it off meanwhile', async () => {
    onAPhone()
    renderPage(
      withList({ items: [wanted({ bought: [{ amount: 1, unit: 'kg', by_name: 'Kim' }], kept: true })] }),
    )

    expect(await screen.findByText('1 kg bought by Kim')).toBeTruthy()
    expect(screen.getByText(/Somebody took this off while it was being changed/)).toBeTruthy()
  })

  it('folds away what is already at home', async () => {
    onAPhone()
    renderPage(withList())

    expect(await screen.findByRole('heading', { name: 'Already at home' })).toBeTruthy()
    expect(screen.queryByText('Rice')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show the 1 thing there is enough of' }))

    expect(screen.getByText('Rice')).toBeTruthy()
  })

  it('ticks a thing into the cart, and back out of it', async () => {
    onAPhone()
    const tickShoppingItem = vi.fn<ShoppingApi['tickShoppingItem']>(() => Promise.resolve(undefined))
    const untickShoppingItem = vi.fn<ShoppingApi['untickShoppingItem']>(() => Promise.resolve(undefined))
    renderPage(withList({}, { tickShoppingItem, untickShoppingItem }))

    fireEvent.click(await screen.findByLabelText('Bought Oatmeal'))
    await waitFor(() => expect(tickShoppingItem).toHaveBeenCalledWith('e-1', 'g-1', { seen: 41 }))
    await waitFor(() => expect(screen.getByLabelText('Bought Salt')).toHaveProperty('disabled', false))

    fireEvent.click(screen.getByLabelText('Bought Salt'))
    await waitFor(() => expect(untickShoppingItem).toHaveBeenCalledWith('e-1', 'g-3', { seen: 41 }))
  })

  it('says who has what in the cart', async () => {
    onAPhone()
    renderPage(withList())

    expect(await screen.findByRole('heading', { name: 'In the cart' })).toBeTruthy()
    expect(screen.getByText(/^Kim · 31 Jul/)).toBeTruthy()
  })

  it('puts one thing away, starting from its first room and what was to buy', async () => {
    onAPhone()
    const putShoppingAway = vi.fn<ShoppingApi['putShoppingAway']>(() => Promise.resolve({ gone: [] }))
    renderPage(withList({}, { putShoppingAway }))

    fireEvent.click(await screen.findByRole('button', { name: 'Put away Salt' }))
    const form = screen.getByRole('form', { name: 'Put away Salt' })

    expect(within(form).getByLabelText('Room')).toHaveProperty('value', 'pl-2')
    expect(within(form).getByLabelText('Amount')).toHaveProperty('value', '2')
    fireEvent.input(within(form).getByLabelText('Amount'), { target: { value: '2.5' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(putShoppingAway).toHaveBeenCalledWith('e-1', {
        items: [{ item_id: 'g-3', place_id: 'pl-2', amount: 2.5, unit: 'kg' }],
        seen: 41,
      }),
    )
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Put away Salt' })).toBeNull())
  })

  it('puts away what lives nowhere yet in no room, with what was needed, or with no amount', async () => {
    onAPhone()
    const putShoppingAway = vi.fn<ShoppingApi['putShoppingAway']>(() => Promise.resolve({ gone: [] }))
    renderPage(withList({}, { putShoppingAway }))

    fireEvent.click(await screen.findByRole('button', { name: 'Put away Saffron' }))
    const form = screen.getByRole('form', { name: 'Put away Saffron' })

    expect(within(form).getByLabelText('Amount')).toHaveProperty('value', '1')
    expect(within(form).getByLabelText('Unit')).toHaveProperty('value', 'pkt')
    fireEvent.input(within(form).getByLabelText('Amount'), { target: { value: '' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(putShoppingAway).toHaveBeenCalledWith('e-1', {
        items: [{ item_id: 'g-4', place_id: null, amount: null, unit: 'pkt' }],
        seen: 41,
      }),
    )
  })

  it('keeps the form open when putting away did not go through', async () => {
    onAPhone()
    const said = 'Grotti cannot be reached just now, so nothing was changed. Try again in a while.'
    renderPage(
      withList({}, { putShoppingAway: () => Promise.reject(apiError(503, 'grotti_unreachable', said)) }),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Put away Salt' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(said)).toBeTruthy()
    expect(screen.getByRole('form', { name: 'Put away Salt' })).toBeTruthy()
  })

  it('says who has put away what is still in the cart, and takes it off without counting it again', async () => {
    onAPhone()
    const clearShopping = vi.fn<ShoppingApi['clearShopping']>(() => Promise.resolve(undefined))
    renderPage(withList({ items: [SALT_THERE, CARTED_SAFFRON] }, { clearShopping }))

    expect(await screen.findByText(/^Kim has already put away what was bought of this/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Put away Saffron' }))
    expect(screen.queryByRole('button', { name: 'Take it off the list' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Put away Salt' }))
    const form = within(screen.getByRole('form', { name: 'Put away Salt' }))
    expect(form.getByLabelText('Amount')).toHaveProperty('value', '')
    fireEvent.click(form.getByRole('button', { name: 'Take it off the list' }))

    await waitFor(() => expect(clearShopping).toHaveBeenCalledWith('e-1', { item_ids: ['g-3'], seen: 41 }))
    expect(screen.queryByRole('form', { name: 'Put away Salt' })).toBeNull()
  })

  it('asks for the amount again when the thing turns out to have been put away', async () => {
    onAPhone()
    const getShoppingList = vi
      .fn<ShoppingApi['getShoppingList']>()
      .mockResolvedValueOnce({ list: listed(), buying_for: null })
      .mockResolvedValue({ list: listed({ items: [SALT_THERE] }), buying_for: null })
    renderPage(stub({ getShoppingList }))

    fireEvent.click(await screen.findByRole('button', { name: 'Put away Salt' }))
    const amount = () =>
      within(screen.getByRole('form', { name: 'Put away Salt' })).getByLabelText<HTMLInputElement>('Amount')
    expect(amount().value).toBe('2')

    fireEvent(globalThis.window, new Event('focus'))
    await waitFor(() => expect(amount().value).toBe(''))
  })

  it('says of what is still to buy that it was put away, or taken off, meanwhile', async () => {
    onAPhone()
    const put_away = { ...SALT_THERE, ticked: null }
    renderPage(withList({ items: [put_away, wanted({ id: 'g-9', name: 'Rice', kept: true })] }))

    expect(
      await screen.findByText(/^Kim has already put away what was bought.*an organiser can settle it/u),
    ).toBeTruthy()
    expect(screen.getByText(/^Somebody took this off while it was being changed/u)).toBeTruthy()
  })

  describe('putting everything in the cart away', () => {
    const EVERYTHING = { name: 'Put away everything in the cart' }
    const SALT = { item_id: 'g-3', place_id: 'pl-2', amount: 2, unit: 'kg' }
    const SAFFRON = { item_id: 'g-4', place_id: null, amount: 1, unit: 'pkt' }

    const opened = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Put everything away…' }))

      return within(screen.getByRole('form', EVERYTHING))
    }

    const putting = () => vi.fn<ShoppingApi['putShoppingAway']>(() => Promise.resolve({ gone: [] }))

    type Form = Awaited<ReturnType<typeof opened>>

    const row = (form: Form, name: string) => within(form.getByRole('group', { name }))
    const type = (form: Form, name: string, field: 'Amount' | 'Unit', value: string) =>
      fireEvent.input(row(form, name).getByLabelText(field), { target: { value } })
    const submit = (form: Form) => form.getByRole('button', { name: 'Put it all away' })

    it('sends all of it at once as it is filled in from the start, and closes', async () => {
      onAPhone()
      const putShoppingAway = putting()
      renderPage(withList({}, { putShoppingAway }))

      fireEvent.click(submit(await opened()))

      await waitFor(() => expect(screen.queryByRole('form', EVERYTHING)).toBeNull())
      expect(putShoppingAway.mock.calls).toEqual([['e-1', { items: [SALT, SAFFRON], seen: 41 }]])
    })

    it('sends the room, the amount and the unit that somebody changed', async () => {
      onAPhone()
      const putShoppingAway = putting()
      renderPage(withList({}, { putShoppingAway }))

      const form = await opened()
      fireEvent.change(row(form, 'Saffron').getByLabelText('Room'), { target: { value: 'pl-1' } })
      type(form, 'Saffron', 'Amount', '')
      type(form, 'Salt', 'Amount', '500')
      type(form, 'Salt', 'Unit', 'g')
      fireEvent.click(submit(form))

      const items = [
        { ...SALT, amount: 500, unit: 'g' },
        { ...SAFFRON, place_id: 'pl-1', amount: null },
      ]
      await waitFor(() => expect(putShoppingAway).toHaveBeenCalledWith('e-1', { items, seen: 41 }))
    })

    it('leaves what is unticked for later', async () => {
      onAPhone()
      const putShoppingAway = putting()
      renderPage(withList({}, { putShoppingAway }))

      const form = await opened()
      fireEvent.click(form.getByRole('checkbox', { name: 'Put away Salt' }))

      expect(row(form, 'Salt').getByLabelText('Amount')).toHaveProperty('disabled', true)
      expect(row(form, 'Saffron').getByLabelText('Amount')).toHaveProperty('disabled', false)
      fireEvent.click(submit(form))
      await waitFor(() => expect(putShoppingAway).toHaveBeenCalledWith('e-1', { items: [SAFFRON], seen: 41 }))
    })

    it('has nothing to send when nothing is ticked', async () => {
      onAPhone()
      renderPage(withList())

      const form = await opened()
      expect(submit(form)).toHaveProperty('disabled', false)
      fireEvent.click(form.getByRole('checkbox', { name: 'Put away Salt' }))
      fireEvent.click(form.getByRole('checkbox', { name: 'Put away Saffron' }))

      expect(submit(form)).toHaveProperty('disabled', true)
    })

    it.each([
      ['Amount', '-1', '1'],
      ['Amount', '1000001', '1000000'],
      ['Unit', '  ', 'kg'],
    ] as const)(
      'sends nothing while the %s is “%s”, unless its thing is unticked',
      async (field, wrong, right) => {
        onAPhone()
        const putShoppingAway = putting()
        renderPage(withList({}, { putShoppingAway }))

        const form = await opened()
        const typed = row(form, 'Salt').getByLabelText(field)
        type(form, 'Salt', field, wrong)
        fireEvent.click(submit(form))
        expect(typed).toHaveProperty('validity.valid', false)
        expect(putShoppingAway).not.toHaveBeenCalled()

        type(form, 'Salt', field, right)
        expect(typed).toHaveProperty('validity.valid', true)

        type(form, 'Salt', field, wrong)
        fireEvent.click(form.getByRole('checkbox', { name: 'Put away Salt' }))
        fireEvent.click(submit(form))
        await waitFor(() =>
          expect(putShoppingAway).toHaveBeenCalledWith('e-1', { items: [SAFFRON], seen: 41 }),
        )
      },
    )

    it('stays open with what was typed when it did not go through', async () => {
      onAPhone()
      renderPage(withList({}, { putShoppingAway: () => Promise.reject(new Error('lost')) }))

      const form = await opened()
      type(form, 'Salt', 'Amount', '7')
      fireEvent.click(submit(form))

      const still_open = within(screen.getByRole('form', EVERYTHING))
      const said = await still_open.findByText('Could not put those away.')
      expect(document.activeElement).toBe(said)
      expect(row(still_open, 'Salt').getByLabelText('Amount')).toHaveProperty('value', '7')
    })

    it('says nothing about an earlier failure when it is opened again', async () => {
      onAPhone()
      renderPage(withList({}, { putShoppingAway: () => Promise.reject(new Error('lost')) }))

      const form = await opened()
      fireEvent.click(submit(form))
      expect(await screen.findByText('Could not put those away.')).toBeTruthy()

      fireEvent.click(form.getByRole('button', { name: 'Cancel' }))
      await opened()
      expect(screen.queryByText('Could not put those away.')).toBeNull()

      fireEvent.click(submit(within(screen.getByRole('form', EVERYTHING))))
      expect(await screen.findByText('Could not put those away.')).toBeTruthy()
      fireEvent.click(form.getByRole('button', { name: 'Cancel' }))
      fireEvent.click(screen.getByRole('button', { name: 'Put away Salt' }))
      expect(screen.queryByText('Could not put those away.')).toBeNull()
    })

    it('starts with what has been put away already unticked, and says who did that', async () => {
      onAPhone()
      const putShoppingAway = putting()
      renderPage(withList({ items: [SALT_THERE, CARTED_SAFFRON] }, { putShoppingAway }))

      const form = await opened()
      expect(form.getByRole('checkbox', { name: 'Put away Salt' })).toHaveProperty('checked', false)
      expect(row(form, 'Salt').getByLabelText('Amount')).toHaveProperty('value', '')
      expect(row(form, 'Salt').getByText(/^Kim has already put away what was bought of this/u)).toBeTruthy()
      expect(row(form, 'Saffron').queryByText(/has already put away/u)).toBeNull()

      fireEvent.click(submit(form))
      await waitFor(() => expect(putShoppingAway).toHaveBeenCalledWith('e-1', { items: [SAFFRON], seen: 41 }))
    })

    it('unticks what turns out to have been put away, until somebody ticks it again', async () => {
      onAPhone()
      const later = { ...PUT_AWAY, at: '2026-07-31T10:09:00.000Z' }
      const getShoppingList = vi
        .fn<ShoppingApi['getShoppingList']>()
        .mockResolvedValueOnce({ list: listed({ items: CARTED }), buying_for: null })
        .mockResolvedValueOnce({ list: listed({ items: [SALT_THERE, CARTED_SAFFRON] }), buying_for: null })
        .mockResolvedValue({
          list: listed({ items: [{ ...SALT_THERE, put_away: later }, SAFFRON_THERE] }),
          buying_for: null,
        })
      renderPage(stub({ getShoppingList, putShoppingAway: () => Promise.reject(new Error('lost')) }))

      const form = await opened()
      const salt = () => form.getByRole('checkbox', { name: 'Put away Salt' })
      fireEvent.click(submit(form))
      await form.findByText('Could not put those away.')
      expect(salt()).toHaveProperty('checked', true)

      fireEvent(globalThis.window, new Event('focus'))
      await waitFor(() => expect(salt()).toHaveProperty('checked', false))
      expect(form.getByRole('checkbox', { name: 'Put away Saffron' })).toHaveProperty('checked', true)

      fireEvent.click(salt())
      expect(salt()).toHaveProperty('checked', true)

      fireEvent(globalThis.window, new Event('focus'))
      await waitFor(() => expect(salt()).toHaveProperty('checked', false))
      expect(submit(form)).toHaveProperty('disabled', true)
    })

    it('takes what was bought again as something new', async () => {
      onAPhone()
      const again = {
        ...CARTED_SALT,
        to_buy: [{ amount: 15, unit: 'kg' }],
        ticked: { by_name: 'Kim', at: '2026-07-31T10:12:00.000Z' },
      }
      const getShoppingList = vi
        .fn<ShoppingApi['getShoppingList']>()
        .mockResolvedValueOnce({ list: listed({ items: CARTED }), buying_for: null })
        .mockResolvedValue({ list: listed({ items: [again, CARTED_SAFFRON] }), buying_for: null })
      renderPage(stub({ getShoppingList }))

      const form = await opened()
      type(form, 'Salt', 'Amount', '10')
      fireEvent(globalThis.window, new Event('focus'))

      await waitFor(() => expect(row(form, 'Salt').getByLabelText('Amount')).toHaveProperty('value', '15'))
      expect(form.getByRole('checkbox', { name: 'Put away Salt' })).toHaveProperty('checked', false)
    })

    it('says which things somebody else had taken care of', async () => {
      onAPhone()
      renderPage(
        withList(
          {},
          { putShoppingAway: (_, { items }) => Promise.resolve({ gone: items.map((one) => one.item_id) }) },
        ),
      )

      fireEvent.click(submit(await opened()))

      const said =
        'Salt, Saffron had already been put away or taken off, so nothing more of that was counted.'
      expect(await screen.findByText(said)).toBeTruthy()
      expect(screen.queryByRole('form', EVERYTHING)).toBeNull()

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Put everything away…' })).toHaveProperty(
          'disabled',
          false,
        ),
      )
      await opened()
      expect(screen.queryByText(said)).toBeNull()
    })

    it('puts a thing nowhere in particular when its room is no longer there', async () => {
      onAPhone()
      const putShoppingAway = putting()
      const getPantryPlaces = vi
        .fn<ShoppingApi['getPantryPlaces']>()
        .mockResolvedValueOnce({ places: PLACES })
        .mockResolvedValue({ places: PLACES.filter(({ id }) => id !== SALT.place_id) })
      renderPage(withList({}, { putShoppingAway, getPantryPlaces }))

      const form = await opened()
      const room = () => row(form, 'Salt').getByLabelText('Room')
      expect(room()).toHaveProperty('value', SALT.place_id)

      fireEvent(globalThis.window, new Event('focus'))
      await waitFor(() => expect(room()).toHaveProperty('value', ''))
      fireEvent.click(submit(form))

      const items = [{ ...SALT, place_id: null }, SAFFRON]
      await waitFor(() => expect(putShoppingAway).toHaveBeenCalledWith('e-1', { items, seen: 41 }))
    })

    it('follows what is in the cart, and keeps what was there as it is filled in', async () => {
      onAPhone()
      const ticked = { by_name: 'Kim', at: '2026-07-31T10:00:00.000Z' }
      const rice = wanted({ id: 'g-5', name: 'Rice', ticked })
      const oats = wanted({ id: 'g-6', name: 'Oats', ticked })
      const asked_again = CARTED.map((item) => ({ ...item, to_buy: [{ amount: 9, unit: 'kg' }] }))
      const getShoppingList = vi
        .fn<ShoppingApi['getShoppingList']>()
        .mockResolvedValueOnce({ list: listed({ items: [...CARTED, rice] }), buying_for: null })
        .mockResolvedValue({ list: listed({ items: [...asked_again, oats] }), buying_for: null })
      renderPage(stub({ getShoppingList }))

      const form = await opened()
      type(form, 'Salt', 'Amount', '7')
      fireEvent(globalThis.window, new Event('focus'))

      expect(await form.findByRole('checkbox', { name: 'Put away Oats' })).toHaveProperty('checked', false)
      expect(form.queryByRole('group', { name: 'Rice' })).toBeNull()
      expect(row(form, 'Salt').getByLabelText('Amount')).toHaveProperty('value', '7')
      expect(row(form, 'Saffron').getByLabelText('Amount')).toHaveProperty('value', '1')
    })

    it('takes the place of putting away one thing, and of clearing, while it is open', async () => {
      onAPhone()
      renderPage(withList())

      fireEvent.click(await screen.findByRole('button', { name: 'Put away Salt' }))
      const form = await opened()

      expect(screen.queryByRole('form', { name: 'Put away Salt' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Put away S/u })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Put everything away…' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Clear without counting' })).toBeNull()

      fireEvent.click(form.getByRole('button', { name: 'Cancel' }))

      expect(screen.queryByRole('form', EVERYTHING)).toBeNull()
      expect(screen.getByRole('button', { name: 'Put away Salt' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Clear without counting' })).toBeTruthy()
    })

    it('is not offered for one thing in the cart', async () => {
      onAPhone()
      renderPage(withList({ items: CARTED.slice(0, 1) }))

      expect(await screen.findByRole('button', { name: 'Put away Salt' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Put everything away…' })).toBeNull()
    })
  })

  it('clears what is in the cart, and only that', async () => {
    onAPhone()
    const clearShopping = vi.fn<ShoppingApi['clearShopping']>(() => Promise.resolve(undefined))
    renderPage(withList({}, { clearShopping }))

    fireEvent.click(await screen.findByRole('button', { name: 'Clear without counting' }))

    await waitFor(() =>
      expect(clearShopping).toHaveBeenCalledWith('e-1', { item_ids: ['g-3', 'g-4'], seen: 41 }),
    )
  })

  it('says how old it is when Grotti cannot be reached', async () => {
    onAPhone()
    renderPage(withList({ trouble: 'unreachable' }))

    expect(await screen.findByText(/Grotti cannot be reached\. This is how it was 31 Jul/)).toBeTruthy()
  })

  it('says that the list is deleted, and lets nobody tick on it', async () => {
    onAPhone()
    renderPage(withList({ gone: true }), BURN, ADMIN)

    expect(await screen.findByText(/This list has been deleted in Grotti/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Choose another list' })).toBeTruthy()
    expect(screen.getByLabelText('Bought Oatmeal')).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Clear without counting' })).toHaveProperty('disabled', true)
  })

  it('names what was ticked off before', async () => {
    onAPhone()
    renderPage(withList({ ticked_before: ['Candles', 'Coffee'] }))

    expect(await screen.findByText(/before this burn had a list in Grotti.*: Candles, Coffee\./)).toBeTruthy()
  })

  it('copies what is still to buy', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    onAPhone()
    renderPage(withList())

    fireEvent.click(await screen.findByRole('button', { name: 'Copy as text' }))

    expect(writeText).toHaveBeenCalledWith(
      '- Oatmeal · 2 kg · Sat 1 Dinner: Soup 3 kg · added by Kim · Hallway left white box',
    )
  })

  it.each([
    ['on a phone', onAPhone],
    ['on a wide screen', onADesktop],
  ])('says %s that nobody has looked at what a thing contains', async (_where, on) => {
    on()
    renderPage({
      ...stub({}, [thing({ unchecked: true })], [aMeal()], []),
      getShoppingList: withList({ items: [wanted()] }).getShoppingList,
    })

    expect(await screen.findByText('New from Grotti: allergies are not checked')).toBeTruthy()
  })

  it.each([
    ['on a phone', onAPhone],
    ['on a wide screen', onADesktop],
  ])('says so %s for a burn without a list in Grotti too, and only where it is so', async (_where, on) => {
    on()
    const rice = thing({
      id: 'p-9',
      name: 'Rice',
      need_more: { by: null, by_name: null, at: '2026-07-01T00:00:00.000Z' },
    })
    renderPage(stub({}, [thing({ unchecked: true }), rice], [aMeal()], []))

    expect(await screen.findAllByText('New from Grotti: allergies are not checked')).toHaveLength(1)
    expect(screen.getByText('Rice')).toBeTruthy()
  })

  it('warns on a phone too about who cannot eat a thing', async () => {
    onAPhone()
    renderPage({
      ...stub(
        {},
        [thing({ allergies: [{ id: 'al-1', label: 'Gluten' }] })],
        [aMeal()],
        [staying({ allergy_item_ids: ['al-1'] })],
      ),
      getShoppingList: withList({ items: [wanted()] }).getShoppingList,
    })

    expect(await screen.findByText('1 cannot eat this')).toBeTruthy()
  })

  it('is a table on a wide screen, which warns about who cannot eat a thing', async () => {
    onADesktop()
    const items = [thing({ allergies: [{ id: 'al-1', label: 'Gluten' }] })]
    renderPage({
      ...stub({}, items, [aMeal()], [staying({ allergy_item_ids: ['al-1'] })]),
      getShoppingList: withList().getShoppingList,
    })

    const row = (await screen.findByRole('rowheader', { name: 'Oatmeal' })).closest('tr')

    expect([...(row?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent)).toEqual([
      '',
      '3 kg',
      'not counted',
      '2 kg',
      'Hallway left white box',
      'Sat 1 Dinner: Soup 3 kg · added by Kim1 cannot eat this',
    ])
  })
})

describe('what a form for putting away starts with', () => {
  const item = { to_buy: [], needed: [] }

  it('adds up several amounts in the unit the pantry counts in, where that can be done', () => {
    const several = [
      { amount: 1, unit: 'kg' },
      { amount: 500, unit: 'g' },
    ]

    expect(startingWith({ ...item, to_buy: several }, 'g')).toEqual({ amount: 1500, unit: 'g' })
    expect(startingWith({ ...item, to_buy: several }, 'pkt')).toEqual({ amount: undefined, unit: 'pkt' })
  })

  it('has only the unit where no amount is asked for', () => {
    expect(startingWith(item, 'kg')).toEqual({ unit: 'kg' })
  })
})
