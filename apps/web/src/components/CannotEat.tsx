import type { AllergyTag, Eater } from '@sage-burner/shared'

import { cannotEat } from '@sage-burner/shared'

export const CannotEat = ({
  allergies,
  roster,
}: {
  allergies: readonly Pick<AllergyTag, 'id'>[]
  roster: readonly Eater[]
}) => {
  const { who } = cannotEat(
    roster,
    null,
    allergies.map((tag) => tag.id),
  )

  return who.length === 0 ? null : <span class="allergy-said">{who.length} cannot eat this</span>
}
