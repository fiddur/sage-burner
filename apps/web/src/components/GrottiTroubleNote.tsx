import type { GrottiSource } from '@sage-burner/shared'

import { localMoment } from '../datetime.ts'

const troubles = {
  stopped: 'The connection to Grotti has stopped. An organiser has to connect it again.',
  unreachable: 'Grotti cannot be reached.',
} as const satisfies Record<NonNullable<GrottiSource['trouble']>, string>

export const GrottiTroubleNote = ({ trouble, read_at }: Pick<GrottiSource, 'read_at' | 'trouble'>) =>
  trouble === null ? null : (
    <p class="grotti-trouble" role="status">
      {troubles[trouble]}
      {read_at !== null && ` This is how it was ${localMoment(read_at)}.`}
    </p>
  )
