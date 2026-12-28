import { adminGrottiPage } from '@sage-burner/shared'

import { useWhyNoPantry } from '../installation.tsx'
import { isAdmin, useViewer } from '../viewer.tsx'
import { ErrorText } from './ErrorText.tsx'
import { GuardedPage } from './GuardedPage.tsx'

export const NoPantry = ({ title }: { title: string }) => {
  const why = useWhyNoPantry()
  const admin = isAdmin(useViewer())

  return (
    <GuardedPage title={title} require="approved">
      <h1>{title}</h1>

      {why === 'loading' && <p class="form-note">One moment…</p>}

      {why === 'unreachable' && (
        <ErrorText message="Could not reach the server. Check your connection and reload the page." />
      )}

      {why === 'not-connected' && (
        <p>
          The pantry and the shopping list come from Grotti, which is not connected yet.{' '}
          {admin ? <a href={adminGrottiPage()}>Connect it</a> : 'An organiser can connect it.'}
        </p>
      )}
    </GuardedPage>
  )
}
