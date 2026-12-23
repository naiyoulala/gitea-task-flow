import type { FocusPreferences, Shortcut } from './preferences'

export type Phase = 'work' | 'rest'
export type TimerAction = Shortcut | 'skip'
export type TimerStatus = 'ready' | 'running' | 'paused' | 'waiting' | 'delay'
export interface TimerState {
  phase: Phase
  status: TimerStatus
  seconds: number
  total: number
}
export type TimerEvent = 'start' | 'pause' | 'resume' | 'reset' | 'skip' | 'focus' | 'finish' | 'tick'
export type Sound = 'tick' | Phase

export function formatTime(seconds: number): string {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}
export function phaseLabel(timer: TimerState): string { return timer.phase === 'work' ? '专注' : '休息' }
export function toggleLabel(timer: TimerState): string {
  return timer.status === 'running' ? '暂停' : timer.status === 'paused' ? '继续' : '开始'
}
export function timerLabel(timer: TimerState): string {
  const phase = phaseLabel(timer)
  if (timer.status === 'waiting') return '等待操作后开始专注'
  if (timer.status === 'paused') return phase + '已暂停'
  if (timer.status === 'ready') return phase + '待开始'
  if (timer.status === 'delay') return '即将开始休息'
  return phase + '中'
}

// A deadline avoids accumulating interval drift. Each round has exactly one
// status, so a reset can never leave behind a delayed start or idle watcher.
export class FocusTimer {
  private phase: Phase = 'work'
  private status: TimerStatus = 'ready'
  private remaining: number
  private deadline = 0
  constructor(private prefs: FocusPreferences, private readonly emit: (event: TimerEvent, state: TimerState) => void) {
    this.remaining = this.duration
  }

  private get duration(): number { return this.prefs[this.phase] * 60000 }
  get state(): TimerState {
    return { phase: this.phase, status: this.status, seconds: Math.ceil(this.remaining / 1000), total: this.duration / 1000 }
  }
  get listening(): boolean { return this.status === 'waiting' }

  configure(next: FocusPreferences): void {
    const changed = next[this.phase] !== this.prefs[this.phase]
    this.prefs = next
    if (!next.enabled) {
      this.phase = 'work'
      this.status = 'ready'
      this.remaining = this.duration
      this.deadline = 0
      return
    }
    if (changed || (this.listening && !next.autoWork) || (this.status === 'delay' && !next.autoRest)) this.reset()
  }

  private reset(): void {
    this.remaining = this.duration
    this.status = 'ready'
    this.emit('reset', this.state)
  }
  private start(now: number): void {
    const resumed = this.status === 'paused'
    this.deadline = now + this.remaining
    this.status = 'running'
    this.emit(resumed ? 'resume' : 'start', this.state)
  }
  private enter(phase: Phase, now: number, event: 'finish' | 'skip' | 'focus'): void {
    this.phase = phase
    this.remaining = this.duration
    this.status = 'ready'
    if (phase === 'rest' && this.prefs.autoRest) {
      this.status = 'delay'
      this.deadline = now + 1500
    } else if (phase === 'work' && this.prefs.autoWork) this.status = 'waiting'
    this.emit(event, this.state)
  }

  action(command: TimerAction, now: number): void {
    if (!this.prefs.enabled) return
    if (command === 'reset') return this.reset()
    if (command === 'focus') return this.enter('work', now, 'focus')
    if (command === 'skip') return this.enter(this.phase === 'work' ? 'rest' : 'work', now, 'skip')
    if (this.status !== 'running') return this.start(now)
    if (now >= this.deadline) return this.advance(now)
    this.remaining = Math.min(this.duration, this.deadline - now)
    this.status = 'paused'
    this.emit('pause', this.state)
  }

  advance(now: number, active = false): void {
    if (!this.prefs.enabled) return
    if ((this.status === 'delay' && now >= this.deadline) || (this.listening && active)) return this.start(now)
    if (this.status !== 'running') return
    if (now >= this.deadline) return this.enter(this.phase === 'work' ? 'rest' : 'work', now, 'finish')
    const previous = Math.ceil(this.remaining / 1000)
    this.remaining = Math.min(this.duration, this.deadline - now)
    if (this.state.seconds !== previous) this.emit('tick', this.state)
  }
}

export function timerSound(event: TimerEvent, state: TimerState, prefs: FocusPreferences): Sound | undefined {
  if (!prefs.volume) return
  if (event === 'finish') return state.phase
  if (event === 'tick' && (state.phase === 'work' ? prefs.tickWork : prefs.tickRest)) return 'tick'
}
