import type { MotionPreference } from '../types'
import type { FocusPreferences } from './preferences'
import type { Sound, TimerAction, TimerEvent, TimerState } from './timer'
export const focusWindowEvent = 'taskflow-focus-window'
export const stripWidth = 160
export const stripHeight = 40
export const stripMenuGap = 6

export function stripDimensions(size: FocusPreferences['stripSize']) {
  const scale = { small: 0.8, medium: 1, large: 1.3 }[size]
  return { width: stripWidth * scale, height: stripHeight * scale, scale }
}

export type FocusRole = 'workspace' | 'strip' | 'settings' | 'web'
export interface FocusSnapshot {
  timer: TimerState
  // Only live updates carry events. A new window must not replay an old finish.
  event?: TimerEvent
  motion?: MotionPreference
  prefs: FocusPreferences
  conflicts: string[]
}
export type FocusCommand = TimerAction | 'show' | 'hide' | 'settings' | 'closeSettings'
export interface FocusApi {
  role: FocusRole
  platform: string
  read(): Promise<FocusSnapshot>
  command(command: FocusCommand): Promise<void>
  save(changes: Partial<FocusPreferences>): Promise<string | undefined>
  menu(open: boolean): Promise<boolean>
  recording(active: boolean): void
  setMotion?(preference: MotionPreference): void
  onChange(listener: (snapshot: FocusSnapshot) => void): () => void
  onSound(listener: (sound: Sound, volume: number) => void): () => void
}
