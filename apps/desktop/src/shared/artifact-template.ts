/** The values that a template can name, by root: {{item.title}} reads `title` of the root `item`. */
export type Scope = Readonly<Record<string, unknown>>

const PLACEHOLDER = /\{\{(.*?)\}\}/gs
const ONLY_PLACEHOLDER = /^\{\{((?:(?!\}\}).)*)\}\}$/s

export function lookup(value: unknown, path: string): unknown {
  return path
    .trim()
    .split('.')
    .reduce<unknown>(
      (current, key) => (typeof current === 'object' && current !== null && Object.hasOwn(current, key) ? (current as Scope)[key] : undefined),
      value
    )
}

export function toText(value: unknown): string {
  if (value === undefined || value === null) return ''
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

export function fillText(template: string, scope: Scope): string {
  return template.replace(PLACEHOLDER, (_, path: string) => toText(lookup(scope, path)))
}

/**
 * Fills every template in a tool argument. A string that is one placeholder and
 * nothing else keeps the type of its value, so a numeric id stays a number. An
 * argument without a value is left out.
 */
export function fillArgs(value: unknown, scope: Scope): unknown {
  if (typeof value === 'string') {
    const path = ONLY_PLACEHOLDER.exec(value)?.[1]
    return path === undefined ? fillText(value, scope) : lookup(scope, path)
  }
  if (Array.isArray(value)) return value.map((entry) => fillArgs(entry, scope)).filter((entry) => entry !== undefined)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, entry]) => [key, fillArgs(entry, scope)] as const)
      .filter(([, entry]) => entry !== undefined)
  )
}

/** Every path that the templates inside a value name. */
export function placeholders(value: unknown): string[] {
  if (typeof value === 'string') return Array.from(value.matchAll(PLACEHOLDER), ([, path]) => path.trim())
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(placeholders) : []
}
