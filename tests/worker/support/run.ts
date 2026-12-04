import { inject } from 'vitest'

import { runPaths, type RunPaths } from './paths'

declare module 'vitest' {
  export interface ProvidedContext {
    /** This run's directory under .wrangler/test, created by global-setup.ts. */
    a2TestRoot: string
  }
}

/** The directories global setup prepared for the current test run. */
export function currentRun(): RunPaths {
  return runPaths(inject('a2TestRoot'))
}
