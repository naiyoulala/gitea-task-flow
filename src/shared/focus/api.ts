import type { FocusPreferences } from './preferences'
import type { Sound, TimerAction, TimerState } from './timer'
export const focusWindowEvent = 'taskflow-focus-window'
export const stripWidth = 160
export const stripHeight = 40
export const stripMenuGap = 6

export type FocusRole = 'workspace' | 'strip' | 'settings' | 'web'
export interface FocusSnapshot {
  timer: TimerState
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
  onChange(listener: (snapshot: FocusSnapshot) => void): () => void
  onSound(listener: (sound: Sound, volume: number) => void): () => void
}
