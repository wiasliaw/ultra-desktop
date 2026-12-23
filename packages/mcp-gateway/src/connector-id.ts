const MAX_LENGTH = 32

export function connectorId(serverName: string | undefined, taken: ReadonlySet<string>): string {
  const slug = (serverName ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '')
  const base = truncate(slug, MAX_LENGTH) || 'server'
  let id = base
  for (let n = 2; taken.has(id); n += 1) {
    const suffix = `-${n}`
    id = `${truncate(base, MAX_LENGTH - suffix.length)}${suffix}`
  }
  return id
}

function truncate(slug: string, length: number): string {
  return slug.slice(0, length).replace(/-$/, '')
}
