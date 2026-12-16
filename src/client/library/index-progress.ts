const IDLE_MS = 30_000

/** Measure foreground time without progress, not the total cost of a large library. */
export function watchIndexProgress(onIdle: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function renew(): void {
    clearTimeout(timer)
    if (document.visibilityState !== 'hidden') timer = setTimeout(onIdle, IDLE_MS)
  }
  document.addEventListener('visibilitychange', renew)
  renew()
  return {
    renew,
    stop() {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', renew)
    },
  }
}
