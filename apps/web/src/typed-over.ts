import { useEffect, useState } from 'preact/hooks'

export const useTypedOver = (saved: string) => {
  const [typed, setTyped] = useState<string | undefined>(undefined)
  useEffect(() => setTyped(undefined), [saved])

  return [typed, setTyped] as const
}
