import type { ScanInputKind } from './ocr/types'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'])

/** A destination hint only. The scan pipeline still checks the bytes and dimensions. */
export function scanHint(file: File): ScanInputKind | null {
  const dot = file.name.lastIndexOf('.')
  const extension = dot <= 0 ? '' : file.name.slice(dot).toLowerCase()
  if (extension === '.pdf' || file.type === 'application/pdf') return 'pdf'
  if (IMAGE_EXTENSIONS.has(extension) || file.type?.startsWith('image/')) return 'image'
  return null
}

export function isSetlistHelperFilename(name: string): 'csv' | 'html' | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.csv')) return 'csv'
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  return null
}
