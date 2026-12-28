const THIS_MACHINE = ['localhost', '127.0.0.1', '[::1]']

export const grottiOrigin = (typed: string): string | undefined => {
  const trimmed = typed.trim()
  const address = trimmed.includes('://') ? trimmed : `https://${trimmed}`
  if (!URL.canParse(address)) return undefined

  const { origin, protocol, hostname, username, password } = new URL(address)
  if (username !== '' || password !== '') return undefined
  if (protocol === 'https:') return origin

  return protocol === 'http:' && THIS_MACHINE.includes(hostname) ? origin : undefined
}
