import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { JSONReport, JSONReportSpec, JSONReportSuite } from '@playwright/test/reporter'

function specs(suites: JSONReportSuite[]): JSONReportSpec[] {
  return suites.flatMap((suite) => [...suite.specs, ...specs(suite.suites ?? [])])
}

function readReport(directory: string, name: string): JSONReportSuite[] {
  const report = JSON.parse(readFileSync(join(directory, name), 'utf8')) as JSONReport
  if (report.errors.length) throw new Error(`Playwright reported errors in ${name}`)
  return report.suites
}

const directory = process.argv[2]
if (!directory || process.env.E2E_BROWSER !== 'webkit') {
  throw new Error('Expected E2E_BROWSER=webkit and a Playwright report directory')
}

const inventory = readReport(directory, 'discovery.json')
// A shared config exclusion would otherwise hide the same file from both reports.
const files = new Set(inventory.map((suite) => suite.file))
for (const file of globSync('**/*.spec.ts', { cwd: 'tests/e2e' })) {
  if (!files.has(file)) throw new Error(`WebKit discovery omitted ${file}`)
}

// The JSON reporter strips the leading @ from tags, including inherited suite tags.
const marked = specs(inventory).filter((spec) => spec.tags.includes('webkit'))
const remaining = new Map(marked.map((spec) => [spec.id, `${spec.file}: ${spec.title}`]))
if (!remaining.size) throw new Error('No @webkit tests discovered')
if (remaining.size !== marked.length) throw new Error('Duplicate @webkit test IDs in discovery')

for (const spec of specs(readReport(directory, 'run.json'))) {
  const label = `${spec.file}: ${spec.title}`
  if (!remaining.delete(spec.id)) throw new Error(`Unexpected or duplicate WebKit test: ${label}`)
  const [test] = spec.tests
  if (
    spec.tests.length !== 1 ||
    test?.results.length !== 1 ||
    test.results[0]?.status !== 'passed'
  ) {
    throw new Error(`Expected one passing WebKit result: ${label}`)
  }
}
if (remaining.size) throw new Error(`Missing WebKit tests:\n${[...remaining.values()].join('\n')}`)
console.log(`All ${marked.length} discovered @webkit tests ran and passed once.`)
