import type {
  BurnShoppingList,
  GrottiBurn,
  GrottiConnection,
  GrottiHouseholdChoice,
  GrottiMerge,
  GrottiNamed,
  GrottiOutcome,
  GrottiResponse,
} from '@sage-burner/shared'

import {
  GROTTI_PARAM,
  grottiMerges,
  isGrottiOutcome,
  MAX_GROTTI_ADDRESS,
  MAX_OPTION_LABEL,
} from '@sage-burner/shared'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import type { ApiClient } from '../api/client.ts'

import { isApiError } from '../api/client.ts'
import { Destroy } from '../components/Destroy.tsx'
import { ErrorText } from '../components/ErrorText.tsx'
import { GuardedPage } from '../components/GuardedPage.tsx'
import { PendingButton } from '../components/PendingButton.tsx'
import { Table } from '../components/Table.tsx'
import { localMoment } from '../datetime.ts'
import { useSetShowsPantry } from '../installation.tsx'
import { errorMessage, useAction, useLoadInto } from '../load.ts'
import { isAdmin, useViewer } from '../viewer.tsx'

export type AdminGrottiApi = Pick<
  ApiClient,
  | 'chooseGrottiHousehold'
  | 'connectGrotti'
  | 'disconnectGrotti'
  | 'getGrotti'
  | 'getInstallation'
  | 'moveToGrotti'
  | 'setBurnShoppingList'
>

export const POLL_EVERY_MS = 2000

const failures = {
  failed: 'Grotti did not answer as it should, so nothing was connected. Try again.',
  'missing-rights':
    'Sage Burner needs to be allowed all of it in Grotti: the lists, the pantry and acting for people. Connect again and allow all three.',
  refused: 'The connection was not allowed in Grotti, so nothing was changed.',
} as const satisfies Record<Exclude<GrottiOutcome, 'connected'>, string>

const Outcome = ({ outcome, connected }: { outcome: string | undefined; connected: boolean }) => {
  if (outcome === undefined || !isGrottiOutcome(outcome)) return null
  if (outcome !== 'connected') return <ErrorText message={failures[outcome]} />

  return connected ? (
    <p class="form-note" role="status">
      Grotti is connected.
    </p>
  ) : null
}

const badAddress = (failure: unknown): string => {
  if (isApiError(failure) && failure.status === 400) {
    return 'Grotti cannot be connected at that address. Write it like https://grotti.example.org.'
  }

  return isApiError(failure) && failure.code === 'grotti_unreachable'
    ? 'No Grotti answered at that address. Look at how it is written, and that Grotti is running.'
    : errorMessage(failure, 'Could not connect to Grotti.')
}

const isMoving = (connection: GrottiConnection | null | undefined): boolean =>
  connection?.state === 'moving' && connection.move.running

export const AdminGrotti = ({ api }: { api: AdminGrottiApi }) => {
  const admin = isAdmin(useViewer())
  const setShowsPantry = useSetShowsPantry()

  const { loaded, refreshing, refresh, reload } = useLoadInto(
    async (signal) => {
      const grotti = await api.getGrotti(signal)
      const { installation } = await api.getInstallation(signal)

      return { grotti, shows_pantry: installation.shows_pantry }
    },
    ({ shows_pantry }) => setShowsPantry(shows_pantry),
    { enabled: admin, fallback: 'Could not load the connection to Grotti. Please reload the page.' },
  )

  const moving = loaded.status === 'ready' && isMoving(loaded.data.grotti.connection)

  useEffect(() => {
    if (!moving || refreshing) return undefined

    const timer = setInterval(refresh, POLL_EVERY_MS)

    return () => clearInterval(timer)
  }, [moving, refreshing, refresh])

  return (
    <GuardedPage title="Grotti" require="admin">
      <h1>Grotti</h1>

      {loaded.status === 'loading' && <p class="form-note">Loading…</p>}
      {loaded.status === 'failed' && <ErrorText message={loaded.message} />}
      {loaded.status === 'ready' && <Grotti api={api} grotti={loaded.data.grotti} reload={reload} />}
    </GuardedPage>
  )
}

const Grotti = ({
  api,
  grotti,
  reload,
}: {
  api: AdminGrottiApi
  grotti: GrottiResponse
  reload: () => Promise<void>
}) => {
  const { query } = useLocation()
  const outcome: string | undefined = query?.[GROTTI_PARAM]
  const changing = useAction(reload)
  const connecting = useAction()
  const busy = changing.busy || connecting.busy
  const { connection } = grotti
  const [stillOpen, setStillOpen] = useState<string | undefined>(undefined)

  const disconnect = (address: string) => {
    changing.run(async () => {
      const { has_ended } = await api.disconnectGrotti()
      setStillOpen(has_ended ? undefined : address)
    }, 'Could not disconnect Grotti.')
  }

  const connect = (address: string) => {
    connecting.run(async () => {
      const { authorize_url } = await api.connectGrotti({ address })
      globalThis.location.assign(authorize_url)
    }, badAddress)
  }

  return (
    <>
      <Outcome outcome={outcome} connected={connection !== null} />
      <ErrorText message={connecting.error ?? changing.error} />

      {connection === null && stillOpen !== undefined && (
        <p class="grotti-trouble" role="status">
          Sage Burner has forgotten the connection, but could not tell Grotti so. End it there too, under the
          connected apps of whoever connected it: <a href={stillOpen}>open Grotti</a>.
        </p>
      )}

      {connection === null ? (
        <Connect busy={busy} onConnect={connect} />
      ) : (
        <Connected
          grotti={grotti}
          connection={connection}
          busy={busy}
          onConnect={connect}
          onChoose={(choice) =>
            changing.run(() => api.chooseGrottiHousehold(choice), 'Could not choose that household.')
          }
          onMove={() => changing.run(() => api.moveToGrotti(), 'Could not start the move.')}
          onList={(eventId, wanted) =>
            changing.run(() => api.setBurnShoppingList(eventId, wanted), 'Could not choose that list.')
          }
          onDisconnect={() => disconnect(connection.address)}
        />
      )}
    </>
  )
}

const Connected = ({
  grotti,
  connection,
  busy,
  onConnect,
  onChoose,
  onMove,
  onList,
  onDisconnect,
}: {
  grotti: GrottiResponse
  connection: GrottiConnection
  busy: boolean
  onConnect: (address: string) => void
  onChoose: (choice: GrottiHouseholdChoice) => void
  onMove: () => void
  onList: (eventId: string, wanted: BurnShoppingList) => void
  onDisconnect: () => void
}) => {
  const shared = { connection, busy, onConnect }

  return (
    <>
      {connection.state === 'choosing' && <Choose {...shared} onChoose={onChoose} />}
      {connection.state === 'moving' && <Moving {...shared} onMove={onMove} />}
      {connection.state === 'working' && <Working {...shared} grotti={grotti} onList={onList} />}

      {!isMoving(connection) && (
        <Disconnect working={connection.state === 'working'} busy={busy} onDisconnect={onDisconnect} />
      )}
    </>
  )
}

const Connect = ({ busy, onConnect }: { busy: boolean; onConnect: (address: string) => void }) => {
  const [address, setAddress] = useState('')

  return (
    <>
      <p>
        Grotti keeps shared shopping lists and the pantry of a household. Once it is connected, the pantry
        here is moved there and each burn can have a shopping list in it. Until then the pantry and the
        shopping list are hidden here.
      </p>
      <p class="form-note">
        Nobody here needs an account in Grotti, apart from you who connect it. What is sent there is what the
        pantry holds and how much, the meals with what they need, how many want a thing, and the name of
        whoever counts or shops with an id for their account. Who wants what, who is coming and what somebody
        is allergic to stays here.
      </p>

      <form
        class="form"
        onSubmit={(submitted) => {
          submitted.preventDefault()
          if (address.trim() !== '') onConnect(address.trim())
        }}
      >
        <label class="field">
          <span>Address of Grotti</span>
          <input
            type="text"
            inputMode="url"
            autocapitalize="off"
            autocomplete="off"
            spellcheck={false}
            maxLength={MAX_GROTTI_ADDRESS}
            placeholder="https://grotti.example.org"
            value={address}
            onInput={(typed) => setAddress(typed.currentTarget.value)}
          />
        </label>
        <PendingButton
          busy={busy}
          label="Connect"
          busyLabel="Connecting…"
          type="submit"
          disabled={address.trim() === ''}
        />
      </form>
    </>
  )
}

const Trouble = ({
  connection,
  busy,
  onConnect,
}: {
  connection: GrottiConnection
  busy: boolean
  onConnect: (address: string) => void
}) => {
  if (connection.trouble === null) return null

  return connection.trouble === 'stopped' ? (
    <div class="grotti-trouble" role="status">
      <p>The connection has stopped: Grotti does not let Sage Burner in any more. Connect it again.</p>
      <PendingButton
        busy={busy}
        label="Connect again"
        busyLabel="Connecting…"
        type="button"
        onClick={() => onConnect(connection.address)}
      />
    </div>
  ) : (
    <p class="grotti-trouble" role="status">
      Grotti cannot be reached just now.
    </p>
  )
}

const onBothSaid = {
  keep_theirs:
    'Keep the rooms and amounts that Grotti has. Choose this if the pantry has been copied there already.',
  add_ours: 'Add the rooms and amounts from here to those in Grotti.',
} as const satisfies Record<GrottiMerge, string>

const Choose = ({
  connection,
  busy,
  onChoose,
  onConnect,
}: {
  connection: GrottiConnection
  busy: boolean
  onChoose: (choice: GrottiHouseholdChoice) => void
  onConnect: (address: string) => void
}) => {
  const [only, ...others] = connection.households
  const [chosen, setChosen] = useState(others.length === 0 ? only?.id : undefined)
  const [onBoth, setOnBoth] = useState<GrottiMerge | undefined>(undefined)

  return (
    <>
      <Trouble connection={connection} busy={busy} onConnect={onConnect} />

      {connection.households.length === 0 && connection.trouble === null && (
        <p>
          You are in no household in Grotti. <a href={connection.address}>Open Grotti</a>, make one, and come
          back to this page.
        </p>
      )}

      {connection.households.length > 0 && (
        <form
          class="form"
          onSubmit={(submitted) => {
            submitted.preventDefault()
            if (chosen !== undefined && onBoth !== undefined) {
              onChoose({ household_id: chosen, on_both: onBoth })
            }
          }}
        >
          <p>
            Every member here will see the whole pantry of the household you choose: what there is and how
            much, in which room, the notes, and who counted it. They can also count things in it and change
            where they are. The same goes for everything on a shopping list that a burn uses, also what the
            household has put there for itself.
          </p>

          <fieldset class="grotti-households">
            <legend>Which household keeps the pantry?</legend>
            {connection.households.map((household) => (
              <label key={household.id} class="field-inline">
                <input
                  type="radio"
                  name="household"
                  value={household.id}
                  checked={chosen === household.id}
                  disabled={busy}
                  onChange={() => setChosen(household.id)}
                />
                <span>{household.name}</span>
              </label>
            ))}
          </fieldset>

          <fieldset class="grotti-households">
            <legend>What about a thing that is in both pantries?</legend>
            {grottiMerges.map((merge) => (
              <label key={merge} class="field-inline">
                <input
                  type="radio"
                  name="on-both"
                  value={merge}
                  checked={onBoth === merge}
                  disabled={busy}
                  onChange={() => setOnBoth(merge)}
                />
                <span>{onBothSaid[merge]}</span>
              </label>
            ))}
          </fieldset>

          <p class="form-note">
            Things with the same name become one, and what the household does not have is added there. Nothing
            is removed from Grotti.
          </p>

          <PendingButton
            busy={busy}
            label="Move the pantry there"
            busyLabel="Starting…"
            type="submit"
            disabled={chosen === undefined || onBoth === undefined}
          />
        </form>
      )}
    </>
  )
}

const Moving = ({
  connection,
  busy,
  onConnect,
  onMove,
}: {
  connection: GrottiConnection
  busy: boolean
  onConnect: (address: string) => void
  onMove: () => void
}) => {
  const { done, total, running, problem } = connection.move
  const where = connection.household === null ? 'Grotti' : `${connection.household.name} in Grotti`

  return (
    <>
      <p>{running ? `The pantry is being moved to ${where}.` : `The pantry is not yet moved to ${where}.`}</p>

      {(running || done > 0) && (
        <p class="row">
          <progress aria-label="How much has been moved" value={done} max={Math.max(total, 1)} />
          <span>
            {done} of {total}
          </span>
        </p>
      )}

      {running ? (
        <p class="form-note">You can leave this page. The move goes on by itself.</p>
      ) : (
        <>
          <ErrorText message={problem ?? 'The move stopped on the way. Nothing is lost.'} />
          <Trouble connection={connection} busy={busy} onConnect={onConnect} />
          {connection.trouble !== 'stopped' && (
            <p>
              <PendingButton
                busy={busy}
                label="Try again"
                busyLabel="Starting…"
                type="button"
                onClick={onMove}
              />
            </p>
          )}
        </>
      )}
    </>
  )
}

const Working = ({
  grotti,
  connection,
  busy,
  onConnect,
  onList,
}: {
  grotti: GrottiResponse
  connection: GrottiConnection
  busy: boolean
  onConnect: (address: string) => void
  onList: (eventId: string, wanted: BurnShoppingList) => void
}) => (
  <>
    <Trouble connection={connection} busy={busy} onConnect={onConnect} />

    <p>
      The pantry is kept at <a href={connection.address}>{new URL(connection.address).host}</a>
      {connection.household !== null && (
        <>
          , in the household <strong>{connection.household.name}</strong>
        </>
      )}
      . Rooms are added, renamed and put in order <a href={`${connection.address}/household`}>there</a>.
    </p>
    <p class="form-note">
      Connected {connection.connected_by_name === null ? '' : `by ${connection.connected_by_name} `}
      {localMoment(connection.connected_at)}.
      {connection.read_at !== null && ` Last read ${localMoment(connection.read_at)}.`}
    </p>

    <h2>Shopping lists</h2>
    <p class="form-note">
      What the meals of a burn need and what people there want is put on its list. Two burns can share one.
      Every member here sees everything on the list of a burn and can tick it off, also what the household has
      put there for itself.
    </p>

    {grotti.burns.length === 0 ? (
      <p class="form-note">There is no burn coming up.</p>
    ) : (
      <Table>
        <thead>
          <tr>
            <th scope="col">Burn</th>
            <th scope="col">Shopping list</th>
          </tr>
        </thead>
        <tbody>
          {grotti.burns.map((burn) => (
            <tr key={burn.event_id}>
              <th scope="row">{burn.name}</th>
              <td>
                <ListOf
                  key={burn.list?.id ?? ''}
                  burn={burn}
                  lists={grotti.lists}
                  busy={busy}
                  onList={(wanted) => onList(burn.event_id, wanted)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    )}
  </>
)

const NEW_LIST = 'new list'

const withChosen = (lists: readonly GrottiNamed[], chosen: GrottiBurn['list']): readonly GrottiNamed[] =>
  chosen === null || lists.some((list) => list.id === chosen.id) ? lists : [chosen, ...lists]

const ListOf = ({
  burn,
  lists,
  busy,
  onList,
}: {
  burn: GrottiBurn
  lists: readonly GrottiNamed[]
  busy: boolean
  onList: (wanted: BurnShoppingList) => void
}) => {
  const [naming, setNaming] = useState<string | undefined>(undefined)

  return (
    <div class="grotti-list-of">
      <select
        aria-label={`Shopping list for ${burn.name}`}
        disabled={busy}
        value={naming === undefined ? (burn.list?.id ?? '') : NEW_LIST}
        onChange={(chosen) => {
          const { value } = chosen.currentTarget
          if (value === NEW_LIST) {
            setNaming(burn.name.slice(0, MAX_OPTION_LABEL))
            return
          }

          setNaming(undefined)
          if (value !== (burn.list?.id ?? '')) onList({ list_id: value === '' ? null : value })
        }}
      >
        <option value="">No list</option>
        {withChosen(lists, burn.list).map((list) => (
          <option key={list.id} value={list.id}>
            {list.name}
          </option>
        ))}
        <option value={NEW_LIST}>New list…</option>
      </select>

      {naming !== undefined && (
        <form
          class="row"
          onSubmit={(submitted) => {
            submitted.preventDefault()
            if (naming.trim() !== '') onList({ name: naming.trim() })
          }}
        >
          <input
            type="text"
            maxLength={MAX_OPTION_LABEL}
            aria-label={`Name of the new list for ${burn.name}`}
            disabled={busy}
            value={naming}
            onInput={(typed) => setNaming(typed.currentTarget.value)}
          />
          <button type="submit" disabled={busy || naming.trim() === ''}>
            Make it
          </button>
          <button type="button" class="link-button" disabled={busy} onClick={() => setNaming(undefined)}>
            Cancel
          </button>
        </form>
      )}

      {burn.list?.gone === true && (
        <ErrorText message="The list has been deleted in Grotti, or is no longer shared with Sage Burner. Choose another." />
      )}
      {burn.list?.refused === true && !burn.list.gone && (
        <ErrorText message="Grotti does not take what this burn needs, so the list is not kept up to date. The log of Sage Burner says why." />
      )}
    </div>
  )
}

const Disconnect = ({
  working,
  busy,
  onDisconnect,
}: {
  working: boolean
  busy: boolean
  onDisconnect: () => void
}) => (
  <section class="grotti-disconnect">
    <p class="row">
      <Destroy
        what="Grotti"
        verb="Disconnect"
        trigger="Disconnect Grotti"
        because={
          working
            ? 'The pantry stays here as it was last seen, but the pantry and the shopping list are hidden until Grotti is connected again. Nothing is removed in Grotti.'
            : 'Nothing is removed here or in Grotti.'
        }
        busy={busy}
        onDestroy={onDisconnect}
      />
    </p>
  </section>
)
