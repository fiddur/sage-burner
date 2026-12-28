import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AppApi } from './app.tsx'

import {
  FetchedInstallationProvider,
  InstallationProvider,
  useInstallationTitle,
  useSetShowsPantry,
  useShowsPantry,
  useWhyNoPantry,
} from './installation.tsx'

const SHELL_TITLE = 'Sage Burner'

beforeEach(() => {
  document.title = SHELL_TITLE
})

afterEach(cleanup)

const Probe = () => <output>{useInstallationTitle() ?? '-'}</output>

const renderWith = (getInstallation: AppApi['getInstallation']) =>
  render(
    <FetchedInstallationProvider api={{ getInstallation }}>
      <Probe />
    </FetchedInstallationProvider>,
  )

const shown = () => screen.getByRole('status').textContent

describe('FetchedInstallationProvider', () => {
  it('shows nothing until the answer arrives', async () => {
    renderWith(vi.fn<AppApi['getInstallation']>(() => new Promise(() => undefined)))

    expect(shown()).toBe('-')
    await waitFor(() => expect(document.title).toBe(SHELL_TITLE))
  })

  it('hands the title to whoever asks for it', async () => {
    renderWith(
      vi.fn<AppApi['getInstallation']>(() =>
        Promise.resolve({
          installation: {
            title: 'The Burning Sage',
            banner_updated_at: null,
            icon_updated_at: null,
            sends_email: false,
            knows_own_address: true,
            social_logins: [],
            shows_pantry: false,
          },
        }),
      ),
    )

    await waitFor(() => expect(shown()).toBe('The Burning Sage'))
  })

  it('puts it in the browser tab as well as the page', async () => {
    renderWith(
      vi.fn<AppApi['getInstallation']>(() =>
        Promise.resolve({
          installation: {
            title: 'The Burning Sage',
            banner_updated_at: null,
            icon_updated_at: null,
            sends_email: false,
            knows_own_address: true,
            social_logins: [],
            shows_pantry: false,
          },
        }),
      ),
    )

    await waitFor(() => expect(document.title).toBe('The Burning Sage'))
  })

  it('leaves the shell title alone when the request fails', async () => {
    renderWith(vi.fn<AppApi['getInstallation']>(() => Promise.reject(new TypeError('Failed to fetch'))))

    await waitFor(() => expect(shown()).toBe('-'))
    expect(document.title).toBe(SHELL_TITLE)
  })

  it('aborts the request when unmounted', async () => {
    const signals: AbortSignal[] = []
    const getInstallation = vi.fn<AppApi['getInstallation']>((signal) => {
      if (signal !== undefined) signals.push(signal)
      return new Promise(() => undefined)
    })

    const { unmount } = renderWith(getInstallation)
    unmount()

    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
  })
})

describe('InstallationProvider', () => {
  it('states the title without a fetch, and titles the tab the same way', () => {
    render(
      <InstallationProvider title="The Burning Sage">
        <Probe />
      </InstallationProvider>,
    )

    expect(shown()).toBe('The Burning Sage')
    expect(document.title).toBe('The Burning Sage')
  })
})

describe('whether the pantry is shown', () => {
  const Pantry = () => {
    const setShowsPantry = useSetShowsPantry()

    return (
      <button type="button" onClick={() => setShowsPantry(true)}>
        {useShowsPantry() ? 'shown' : useWhyNoPantry()}
      </button>
    )
  }

  const renderPantry = (getInstallation: AppApi['getInstallation']) =>
    render(
      <FetchedInstallationProvider api={{ getInstallation }}>
        <Pantry />
      </FetchedInstallationProvider>,
    )

  const answering = (shows_pantry: boolean) => () =>
    Promise.resolve({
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

  it('is not, until the installation has said so', async () => {
    renderPantry(answering(true))

    expect(screen.getByRole('button').textContent).toBe('loading')
    await waitFor(() => expect(screen.getByRole('button').textContent).toBe('shown'))
  })

  it('tells not connected apart from not reached', async () => {
    renderPantry(answering(false))
    await waitFor(() => expect(screen.getByRole('button').textContent).toBe('not-connected'))
    cleanup()

    renderPantry(() => Promise.reject(new TypeError('Failed to fetch')))
    await waitFor(() => expect(screen.getByRole('button').textContent).toBe('unreachable'))
  })

  it('takes a new answer from the page that connected it', async () => {
    renderPantry(answering(false))
    await waitFor(() => expect(screen.getByRole('button').textContent).toBe('not-connected'))

    fireEvent.click(screen.getByRole('button'))

    expect(screen.getByRole('button').textContent).toBe('shown')
  })
})
