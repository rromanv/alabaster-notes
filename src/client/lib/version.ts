export type DeployChannel = 'production' | 'preview'

/** Formats the Settings → About version line from build constants. */
export function formatAppVersion(
  version: string,
  gitSha: string,
  channel: DeployChannel,
): string {
  const base = version.startsWith('v') ? version : `v${version}`
  return channel === 'preview' ? `${base}-preview.${gitSha}` : `${base} (${gitSha})`
}
