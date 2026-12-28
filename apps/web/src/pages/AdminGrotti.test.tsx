import type { GrottiConnection, GrottiResponse } from '@sage-burner/shared'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { LocationProvider } from 'preact-iso'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Viewer } from '../viewer.tsx'
import type { AdminGrottiApi } from './AdminGrotti.tsx'

import { apiError } from '../api/client.ts'
import { InstallationProvider, useShowsPantry } from '../installation.tsx'
import { ViewerProvider } from '../viewer.tsx'
import { AdminGrotti, POLL_EVERY_MS } from './AdminGrotti.tsx'

const startedAt = `${globalThis.location.pathname}${globalThis.location.search}`

const assign = vi.fn<(url: string | URL) => void>()

beforeEach(() => {
  vi.spyOn(globalThis.location, 'assign').mockImplementation(assign)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  assign.mockReset()
  history.replaceState(null, '', startedAt)
})

const ADMIN: Viewer = {
  status: 'signed-in',
  account: { id: 'a-1', name: 'Ada', avatar: null, roles: ['admin'] },
}

const connection = (over: Partial<GrottiConnection> = {}): GrottiConnection => ({
  address: 'https://grotti.example.org',
  read_at: null,
  trouble: null,
  state: 'working',
  household: { id: 'h-1', name: 'Ekbacken' },
  households: [],
  connected_by_name: 'Ada',
  connected_at: '2026-07-30T10:00:00.000Z',
  move: { done: 0, total: 0, running: false, problem: null },
  ...over,
})

const NOTHING: GrottiResponse = { connection: null, lists: [], burns: [] }

const answer = (
  over: Partial<GrottiConnection> = {},
  rest: Partial<GrottiResponse> = {},
): GrottiResponse => ({
  ...NOTHING,
  connection: connection(over),
  ...rest,
})

const installed = (shows_pantry: boolean) => ({
  installation: {
    title: 'The Burning Sage',
    banner_updated_at: null,
    icon_updated_at: null,
    sends_email: false,
    knows_own_address: true,
    social_logins: [],
    shows_pantry,
  },
})

const stub = (grotti: GrottiResponse, over: Partial<AdminGrottiApi> = {}): AdminGrottiApi => ({
  getGrotti: () => Promise.resolve(grotti),
  getInstallation: () => Promise.resolve(installed(grotti.connection?.state === 'working')),
  connectGrotti: () => Promise.reject(new Error('connectGrotti is not stubbed here')),
  chooseGrottiHousehold: () => Promise.reject(new Error('chooseGrottiHousehold is not stubbed here')),
  moveToGrotti: () => Promise.reject(new Error('moveToGrotti is not stubbed here')),
  disconnectGrotti: () => Promise.reject(new Error('disconnectGrotti is not stubbed here')),
  setBurnShoppingList: () => Promise.reject(new Error('setBurnShoppingList is not stubbed here')),
  ...over,
})

const Shown = () => <output data-testid="shown">{useShowsPantry() ? 'shown' : 'hidden'}</output>

const renderPage = (api: AdminGrottiApi, at = '/admin/grotti') => {
  history.replaceState(null, '', at)

  return render(
    <LocationProvider>
      <InstallationProvider showsPantry={false}>
        <ViewerProvider viewer={ADMIN}>
          <AdminGrotti api={api} />
          <Shown />
        </ViewerProvider>
      </InstallationProvider>
    </LocationProvider>,
  )
}

describe('connecting Grotti', () => {
  const connect = async (address: string) => {
    fireEvent.input(await screen.findByLabelText('Address of Grotti'), { target: { value: address } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  }

  it('says what it does and what is sent, and goes to Grotti to be allowed', async () => {
    const connectGrotti = vi.fn<AdminGrottiApi['connectGrotti']>(() =>
      Promise.resolve({ authorize_url: 'https://grotti.example.org/oauth/authorize?x=1' }),
    )
    renderPage(stub(NOTHING, { connectGrotti }))

    expect(await screen.findByText(/Nobody here needs an account in Grotti/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Disconnect Grotti' })).toBeNull()
    await connect(' grotti.example.org ')

    await waitFor(() => expect(connectGrotti).toHaveBeenCalledWith({ address: 'grotti.example.org' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://grotti.example.org/oauth/authorize?x=1'))
  })

  it('stays, and says why, when the address will not do', async () => {
    renderPage(
      stub(NOTHING, {
        connectGrotti: () => Promise.reject(apiError(400, 'invalid', 'Request failed (400).')),
      }),
    )
    await connect('http://grotti')

    expect(await screen.findByText(/Write it like https:\/\/grotti\.example\.org/)).toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
  })

  it('says that nothing answered there', async () => {
    const said = 'Grotti cannot be reached just now, so nothing was changed. Try again in a while.'
    renderPage(
      stub(NOTHING, { connectGrotti: () => Promise.reject(apiError(503, 'grotti_unreachable', said)) }),
    )
    await connect('https://groti.example.org')

    expect(await screen.findByText(/No Grotti answered at that address/)).toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
  })

  it.each([
    ['failed', /Grotti did not answer as it should/],
    ['missing-rights', /the lists, the pantry and acting for people/],
    ['refused', /was not allowed in Grotti, so nothing was changed/],
  ])('says in words that it came back %s', async (outcome, said) => {
    renderPage(stub(NOTHING), `/admin/grotti?grotti=${outcome}`)

    expect((await screen.findByRole('alert')).textContent).toMatch(said)
  })

  it('says that it is connected while it is, and nothing about an outcome it does not know', async () => {
    renderPage(stub(answer()), '/admin/grotti?grotti=connected')
    expect(await screen.findByText('Grotti is connected.')).toBeTruthy()
    cleanup()

    renderPage(stub(NOTHING), '/admin/grotti?grotti=connected')
    expect(await screen.findByLabelText('Address of Grotti')).toBeTruthy()
    expect(screen.queryByText('Grotti is connected.')).toBeNull()
    cleanup()

    renderPage(stub(NOTHING), '/admin/grotti?grotti=whatever')
    expect(await screen.findByLabelText('Address of Grotti')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('choosing the household', () => {
  const HOUSEHOLDS = [
    { id: 'h-1', name: 'Ekbacken' },
    { id: 'h-2', name: 'Lillstugan' },
  ]

  it('moves the pantry to the one that was picked', async () => {
    const chooseGrottiHousehold = vi.fn<AdminGrottiApi['chooseGrottiHousehold']>(() => Promise.resolve())
    renderPage(
      stub(answer({ state: 'choosing', household: null, households: HOUSEHOLDS }), { chooseGrottiHousehold }),
    )

    expect(await screen.findByText(/Things with the same name become one/)).toBeTruthy()
    const move = screen.getByRole('button', { name: 'Move the pantry there' })
    expect(move).toHaveProperty('disabled', true)

    fireEvent.click(screen.getByRole('radio', { name: 'Lillstugan' }))
    expect(move).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('radio', { name: /Add the rooms and amounts from here/ }))
    fireEvent.click(move)

    await waitFor(() =>
      expect(chooseGrottiHousehold).toHaveBeenCalledWith({ household_id: 'h-2', on_both: 'add_ours' }),
    )
  })

  it('has chosen the only one, and asks whether the pantry has been copied there', async () => {
    const chooseGrottiHousehold = vi.fn<AdminGrottiApi['chooseGrottiHousehold']>(() => Promise.resolve())
    renderPage(
      stub(answer({ state: 'choosing', household: null, households: HOUSEHOLDS.slice(0, 1) }), {
        chooseGrottiHousehold,
      }),
    )

    expect(await screen.findByRole('radio', { name: 'Ekbacken' })).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('radio', { name: /Choose this if the pantry has been copied/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Move the pantry there' }))

    await waitFor(() =>
      expect(chooseGrottiHousehold).toHaveBeenCalledWith({ household_id: 'h-1', on_both: 'keep_theirs' }),
    )
  })

  it('says who will see what before the choice is made, where there is one to make', async () => {
    renderPage(stub(answer({ state: 'choosing', household: null, households: HOUSEHOLDS })))
    const said = await screen.findByText(
      /Every member here will see the whole pantry of the household you choose/,
    )
    const choice = screen.getByRole('group', { name: 'Which household keeps the pantry?' })

    expect(said.textContent).toMatch(/also what the household has put there for itself/)
    expect(said.compareDocumentPosition(choice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    cleanup()

    renderPage(stub(answer({ state: 'choosing', household: null })))
    expect(await screen.findByText(/You are in no household in Grotti/)).toBeTruthy()
    expect(screen.queryByText(/Every member here/)).toBeNull()
  })

  it('tells being in no household apart from not reaching Grotti', async () => {
    renderPage(stub(answer({ state: 'choosing', household: null })))
    expect(await screen.findByText(/You are in no household in Grotti/)).toBeTruthy()
    cleanup()

    renderPage(stub(answer({ state: 'choosing', household: null, trouble: 'unreachable' })))
    expect(await screen.findByText('Grotti cannot be reached just now.')).toBeTruthy()
    expect(screen.queryByText(/You are in no household/)).toBeNull()
  })
})

describe('moving the pantry', () => {
  const moving = (over: Partial<GrottiConnection['move']>) =>
    answer({ state: 'moving', move: { done: 12, total: 190, running: true, problem: null, ...over } })

  it('follows it until it is done, and then shows the pantry again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const answers = [moving({}), moving({ done: 100 }), answer()]
    let asked = 0
    const latest = () => answers[Math.min(asked, answers.length) - 1] ?? NOTHING
    const api = stub(NOTHING, {
      getGrotti: () => {
        asked += 1
        return Promise.resolve(latest())
      },
      getInstallation: () => Promise.resolve(installed(latest().connection?.state === 'working')),
    })
    renderPage(api)

    expect(await screen.findByText('12 of 190')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Disconnect Grotti' })).toBeNull()

    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS)
    expect(await screen.findByText('100 of 190')).toBeTruthy()
    expect(screen.getByTestId('shown').textContent).toBe('hidden')

    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS)
    expect(await screen.findByRole('heading', { name: 'Shopping lists' })).toBeTruthy()
    expect(screen.getByTestId('shown').textContent).toBe('shown')

    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS * 5)
    expect(asked).toBe(3)
  })

  it('goes on following it after an answer that did not come', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let asked = 0
    renderPage(
      stub(NOTHING, {
        getGrotti: () => {
          asked += 1
          return asked === 2 ? Promise.reject(new TypeError('no')) : Promise.resolve(moving({ done: asked }))
        },
      }),
    )
    expect(await screen.findByText('1 of 190')).toBeTruthy()

    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS)
    expect(screen.getByText('1 of 190')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS)

    expect(await screen.findByText('3 of 190')).toBeTruthy()
  })

  it('says what stopped it, and tries again', async () => {
    const moveToGrotti = vi.fn<AdminGrottiApi['moveToGrotti']>(() => Promise.resolve())
    const problem = 'Only somebody who runs the household can add rooms: Cellar.'
    renderPage(stub(moving({ running: false, problem }), { moveToGrotti }))

    expect(await screen.findByText(problem)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(moveToGrotti).toHaveBeenCalledTimes(1))
  })
})

describe('Grotti at work', () => {
  const LISTS = [
    { id: 'l-1', name: 'Summer shopping' },
    { id: 'l-2', name: 'Everyday' },
  ]

  const BURNS: GrottiResponse['burns'] = [
    {
      event_id: 'e-1',
      name: 'Summer burn',
      list: { id: 'l-1', name: 'Summer shopping', gone: false, refused: false },
    },
    { event_id: 'e-2', name: 'Winter burn', list: null },
  ]

  const working = (over: Partial<AdminGrottiApi> = {}, burns = BURNS) =>
    stub(answer({ read_at: '2026-07-31T10:00:00.000Z' }, { lists: LISTS, burns }), over)

  const saved = () => vi.fn<AdminGrottiApi['setBurnShoppingList']>(() => Promise.resolve(NOTHING))

  it('says where the pantry is and its rooms are changed, who connected it and when it was read', async () => {
    renderPage(working())

    expect((await screen.findByRole('link', { name: 'grotti.example.org' })).getAttribute('href')).toBe(
      'https://grotti.example.org',
    )
    expect(screen.getByText('Ekbacken').closest('p')?.textContent).toBe(
      'The pantry is kept at grotti.example.org, in the household Ekbacken. Rooms are added, renamed and put in order there.',
    )
    expect(screen.getByRole('link', { name: 'there' }).getAttribute('href')).toBe(
      'https://grotti.example.org/household',
    )
    expect(screen.getByText(/^Connected by Ada 30 Jul.*Last read 31 Jul/)).toBeTruthy()
  })

  it('gives each burn its list, and says who sees what is on it', async () => {
    const setBurnShoppingList = saved()
    renderPage(working({ setBurnShoppingList }))
    expect(await screen.findByText(/Every member here sees everything on the list of a burn/)).toBeTruthy()

    expect(await screen.findByLabelText('Shopping list for Summer burn')).toHaveProperty('value', 'l-1')
    fireEvent.change(screen.getByLabelText('Shopping list for Winter burn'), { target: { value: 'l-2' } })

    await waitFor(() => expect(setBurnShoppingList).toHaveBeenCalledWith('e-2', { list_id: 'l-2' }))
  })

  it('takes the list away from a burn', async () => {
    const setBurnShoppingList = saved()
    renderPage(working({ setBurnShoppingList }))

    fireEvent.change(await screen.findByLabelText('Shopping list for Summer burn'), { target: { value: '' } })

    await waitFor(() => expect(setBurnShoppingList).toHaveBeenCalledWith('e-1', { list_id: null }))
  })

  it('makes a new list, named after the burn unless something else is written', async () => {
    const setBurnShoppingList = saved()
    renderPage(working({ setBurnShoppingList }))

    const select = await screen.findByLabelText('Shopping list for Winter burn')
    fireEvent.change(select, { target: { value: 'new list' } })
    expect(setBurnShoppingList).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Name of the new list for Winter burn')).toHaveProperty(
      'value',
      'Winter burn',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Make it' }))

    await waitFor(() => expect(setBurnShoppingList).toHaveBeenCalledWith('e-2', { name: 'Winter burn' }))
  })

  it('says that a list is deleted, and still names it', async () => {
    renderPage(
      working({}, [
        {
          event_id: 'e-1',
          name: 'Summer burn',
          list: { id: 'l-9', name: 'Old one', gone: true, refused: false },
        },
      ]),
    )

    expect(
      await screen.findByText(/The list has been deleted in Grotti, or is no longer shared/),
    ).toBeTruthy()
    expect(screen.getByLabelText('Shopping list for Summer burn')).toHaveProperty('value', 'l-9')
  })

  it('offers to connect again when the connection has stopped, at the same address', async () => {
    const connectGrotti = vi.fn<AdminGrottiApi['connectGrotti']>(() =>
      Promise.resolve({ authorize_url: 'https://grotti.example.org/oauth/authorize' }),
    )
    renderPage(stub(answer({ trouble: 'stopped' }), { connectGrotti }))

    fireEvent.click(await screen.findByRole('button', { name: 'Connect again' }))

    await waitFor(() => expect(connectGrotti).toHaveBeenCalledWith({ address: 'https://grotti.example.org' }))
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1))
  })

  it('offers no such thing while it only cannot be reached', async () => {
    renderPage(stub(answer({ trouble: 'unreachable' })))

    expect(await screen.findByText('Grotti cannot be reached just now.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect again' })).toBeNull()
  })

  it('says that Grotti does not take what a burn needs', async () => {
    const list = { id: 'l-1', name: 'Summer shopping', gone: false, refused: true }
    renderPage(working({}, [{ event_id: 'e-1', name: 'Summer burn', list }]))

    expect(await screen.findByText(/Grotti does not take what this burn needs/)).toBeTruthy()
  })

  it.each([
    [true, 0],
    [false, 1],
  ])(
    'asks before disconnecting, and hides the pantry after it (ended there: %s)',
    async (has_ended, notes) => {
      let grotti = answer()
      const disconnectGrotti = vi.fn<AdminGrottiApi['disconnectGrotti']>(() => {
        grotti = NOTHING
        return Promise.resolve({ has_ended })
      })
      renderPage(
        stub(NOTHING, {
          disconnectGrotti,
          getGrotti: () => Promise.resolve(grotti),
          getInstallation: () => Promise.resolve(installed(grotti.connection !== null)),
        }),
      )
      await waitFor(() => expect(screen.getByTestId('shown').textContent).toBe('shown'))

      fireEvent.click(screen.getByRole('button', { name: 'Disconnect Grotti' }))
      expect(screen.getByText(/The pantry stays here as it was last seen/)).toBeTruthy()
      expect(disconnectGrotti).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Really disconnect Grotti' }))

      expect(await screen.findByLabelText('Address of Grotti')).toBeTruthy()
      expect(screen.getByTestId('shown').textContent).toBe('hidden')
      expect(screen.queryAllByText(/could not tell Grotti so/)).toHaveLength(notes)
    },
  )
})
