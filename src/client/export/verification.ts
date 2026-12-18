import type { PreparedFile } from './download'

export class ExportChanged extends Error {}

/** Keep an explicit refusal distinct from a failed read or a native handoff error. */
export async function verifyPreparedFile(file: PreparedFile): Promise<void> {
  if (file.verify && !(await file.verify())) throw new ExportChanged()
}
