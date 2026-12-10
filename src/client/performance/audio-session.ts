export type AudioSessionMode = 'auto' | 'playback'

interface NavigatorAudioSession {
  type: string
}

export interface AudioSessionHost {
  readonly audioSession?: NavigatorAudioSession
}

/**
 * Sets Safari's `navigator.audioSession.type` when supported (e.g. `'playback'` so stage click
 * plays cleanly even with the iOS hardware silent switch, restored to `'auto'` before mic use).
 */
export function setAudioSessionMode(
  mode: AudioSessionMode,
  host: AudioSessionHost | null = typeof navigator !== 'undefined'
    ? (navigator as Navigator & AudioSessionHost)
    : null,
): boolean {
  const session = host?.audioSession
  if (session === undefined) return false
  try {
    session.type = mode
    return true
  } catch {
    return false
  }
}
