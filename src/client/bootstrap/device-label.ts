/**
 * A coarse, human label for this device (A3 PLAN.md §3.2): the kind of device only, never a model,
 * version or fingerprint. Shown to the owner in the device table.
 */
export function deviceLabel(userAgent: string, maxTouchPoints: number): string {
  if (/iPhone/.test(userAgent)) return 'iPhone'
  // iPadOS reports itself as a Mac; touch support tells them apart.
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'iPad'
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'Mac'
  if (/Android/.test(userAgent)) return 'Android'
  if (/Windows/.test(userAgent)) return 'Windows'
  if (/Linux|CrOS/.test(userAgent)) return 'Linux'
  return 'This device'
}
