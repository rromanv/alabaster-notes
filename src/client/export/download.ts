/**
 * Handing files to the browser (B2 PLAN.md §8.3). A file is prepared first; Save and Share are then
 * separate taps, so iOS's rule that sharing needs a fresh tap is met. The app can't know where the
 * browser puts a download, so it never says the file was saved.
 */
export interface PreparedFile {
  readonly name: string
  readonly blob: Blob
  readonly partialBackup?: true
  /** Prepared bytes may no longer be eligible by the time Save or Share is pressed. */
  readonly verify?: () => Promise<boolean>
}

const TEXT = 'text/plain;charset=utf-8'
const REVOKE_AFTER_MS = 10_000

/** UTF-8 text exactly as given (a leading BOM in the text stays in the file). */
export function textFile(name: string, text: string): PreparedFile {
  return { name, blob: new Blob([text], { type: TEXT }) }
}

export async function zipFile(
  name: string,
  files: readonly { name: string; text: string }[],
): Promise<PreparedFile> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const file of files) zip.file(file.name, file.text)
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
  return { name, blob }
}

let lastUrl: string | null = null

export function saveFile(file: PreparedFile, doc: Document = document): void {
  if (lastUrl !== null) URL.revokeObjectURL(lastUrl)
  const url = URL.createObjectURL(file.blob)
  lastUrl = url
  const link = doc.createElement('a')
  link.href = url
  link.download = file.name
  link.rel = 'noopener'
  doc.body.append(link)
  link.click()
  link.remove()
  // Safari may still be reading the URL after the click; revoke later, or on the next export.
  setTimeout(() => {
    URL.revokeObjectURL(url)
    if (lastUrl === url) lastUrl = null
  }, REVOKE_AFTER_MS)
}

interface ShareNavigator {
  canShare?(data: { files: File[] }): boolean
  share?(data: { files: File[] }): Promise<void>
}

function asFile(file: PreparedFile): File {
  return new File([file.blob], file.name, { type: file.blob.type })
}

export function canShareFile(file: PreparedFile, nav: ShareNavigator = navigator): boolean {
  try {
    return nav.canShare?.({ files: [asFile(file)] }) === true && typeof nav.share === 'function'
  } catch {
    return false
  }
}

/** True when the share sheet opened; false when the person closed it or sharing failed. */
export async function shareFile(
  file: PreparedFile,
  nav: ShareNavigator = navigator,
): Promise<boolean> {
  try {
    await nav.share?.({ files: [asFile(file)] })
    return true
  } catch {
    return false
  }
}

/** `alabaster-charts-YYYY-MM-DD.zip`, in the device's local date. */
export function batchName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `alabaster-charts-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`
}
