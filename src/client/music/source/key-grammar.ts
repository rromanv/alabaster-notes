/**
 * How a `{key}` value is written: `G`, `Bb`, `F#m`, `Ebmin`, `A minor`, `D major` (B1 PLAN.md
 * §3.4). Dependency-free, so import review can check a key without loading the engine.
 */
export const KEY_VALUE = /^([A-G][#b♯♭]?)(\s*(?:m|min|minor|-)|\s*(?:maj|major))?$/

export function isKeyValue(value: string): boolean {
  return KEY_VALUE.test(value)
}
