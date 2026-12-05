import type { Notice } from './notices.generated'

/** `zod 4.6.7 · MIT`, or `esbuild · MIT` for code with no version (B1.1 PLAN.md §12 AM12). */
export function noticeLabel(notice: Pick<Notice, 'name' | 'version' | 'license'>): string {
  const name = notice.version === null ? notice.name : `${notice.name} ${notice.version}`
  return `${name} · ${notice.license}`
}
