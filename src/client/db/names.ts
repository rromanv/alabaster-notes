/** Database names (PLAN.md §5.1). */
export const DEVICE_DB_NAME = 'alabaster-device'

export const LIBRARY_DB_PREFIX = 'alabaster-library-'
const LIBRARY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export class InvalidLibraryId extends Error {
  override readonly name = 'InvalidLibraryId'
}

export function isValidLibraryId(libraryId: string): boolean {
  return LIBRARY_ID_PATTERN.test(libraryId)
}

/** Validates the library ID before it becomes part of a database name. */
export function libraryDbName(libraryId: string): string {
  if (!isValidLibraryId(libraryId)) {
    throw new InvalidLibraryId('A library ID must be 1–64 letters, digits, "_" or "-".')
  }
  return `${LIBRARY_DB_PREFIX}${libraryId}`
}
