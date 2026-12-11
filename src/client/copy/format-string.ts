export type CopyParams = Readonly<Record<string, string | number>>

export const PLACEHOLDER = /\{([a-zA-Z]+)\}/g

/** Placeholder names inside a template string, in order. */
export function extractPlaceholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '')
}

/**
 * Fills `{name}` placeholders strictly: every placeholder needs a value and every given key must
 * match a placeholder so missing or stray parameters fail loudly.
 */
export function formatTemplate(
  key: string,
  template: string,
  params: CopyParams = {},
  formatNumber?: (value: number) => string,
): string {
  const names = extractPlaceholders(template)
  const given = Object.keys(params)
  if (names.some((name) => !(name in params)) || given.some((name) => !names.includes(name))) {
    throw new Error(`Copy "${key}" expects {${names.join(', ')}}, got {${given.join(', ')}}.`)
  }
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    const value = params[name]
    if (typeof value === 'number' && formatNumber !== undefined) return formatNumber(value)
    return String(value)
  })
}
