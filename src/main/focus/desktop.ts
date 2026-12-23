import { BrowserWindow, globalShortcut, ipcMain, Notification, powerMonitor } from 'electron'
import type { FocusCommand, FocusSnapshot } from '../../shared/focus/api'
import type { MotionPreference } from '../../shared/types'
import { readPreferences, type FocusPreferences } from '../../shared/focus/preferences'
import { FocusTimer, timerSound, type TimerEvent, type TimerState } from '../../shared/focus/timer'
import { FocusShortcuts } from './shortcuts'
import { FocusStorage } from './storage'
import { FocusWindows } from './windows'

interface DesktopOptions {
  profile: string
  icon: string
  preload: string
  main(): BrowserWindow | null
  load(view: BrowserWindow): Promise<void>
  trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean
}

export class DesktopFocus {
  private readonly storage: FocusStorage
  private readonly timer: FocusTimer
  private readonly windows: FocusWindows
  private readonly shortcuts = new FocusShortcuts(globalShortcut, action => this.timer.action(action, Date.now()))
  private prefs: FocusPreferences
  private repeat?: NodeJS.Timeout
  private readonly notifications = new Set<Notification>()
  private poll?: NodeJS.Timeout
  private moving?: NodeJS.Timeout
  private recording = false
  private motion: MotionPreference = 'system'
  private listenAfter = 0

  constructor(private readonly options: DesktopOptions) {
    this.storage = new FocusStorage(options.profile)
    const { prefs, position } = this.storage.load()
    this.prefs = prefs
    this.timer = new FocusTimer(prefs, (event, state) => this.onEvent(event, state))
    this.windows = new FocusWindows({
      ...options,
      onMove: () => {
        clearTimeout(this.moving)
        this.moving = setTimeout(() => this.persistPosition(), 300)
      },
      onBlurSettings: () => this.setRecording(false)
    }, position)
  }

  start(): void {
    this.installBridge()
    if (this.prefs.enabled) {
      this.shortcuts.apply(this.prefs.keys)
      this.startMonitoring()
    }
    this.update()
  }

  private startMonitoring(): void {
    this.poll = setInterval(this.advance, 250)
    powerMonitor.on('resume', this.advance)
  }

  private stopMonitoring(): void {
    clearInterval(this.poll)
    powerMonitor.off('resume', this.advance)
    clearTimeout(this.repeat)
    this.recording = false
    this.shortcuts.clear()
    for (const message of this.notifications) message.close()
    this.notifications.clear()
  }

  closeWindows(): void {
    this.windows.settings?.destroy()
    this.windows.strip?.destroy()
  }

  private readonly advance = () => {
    const now = Date.now()
    const active = this.timer.listening && now >= this.listenAfter && powerMonitor.getSystemIdleTime() === 0
    this.timer.advance(now, active)
  }

  private persistPosition(): void {
    this.moving = undefined
    try { this.storage.save(this.prefs, this.windows.position) } catch { /* Keep the position for this session. */ }
  }

  private snapshot(event?: TimerEvent): FocusSnapshot {
    const conflicts = this.prefs.enabled && !this.recording ? this.shortcuts.conflicts(this.prefs.keys) : []
    return { timer: this.timer.state, event, motion: this.motion, prefs: this.prefs, conflicts }
  }

  private installBridge(): void {
    const allowed = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => {
      if (!this.options.trusted(event)) return
      const sender = BrowserWindow.fromWebContents(event.sender)
      if (sender && [this.options.main(), this.windows.strip, this.windows.settings].includes(sender)) return sender
    }
    ipcMain.handle('focus:read', event => allowed(event) && this.snapshot())
    ipcMain.on('focus:motion', (event, mode) => {
      if (allowed(event) !== this.options.main() || !['system', 'on', 'off'].includes(mode)) return
      this.motion = mode
      this.windows.strip?.webContents.send('focus:change', this.snapshot())
    })
    ipcMain.handle('focus:command', (event, action: FocusCommand) => {
      const sender = allowed(event)
      if (!sender || !this.prefs.enabled) return
      switch (action) {
        case 'toggle': case 'reset': case 'skip': case 'focus':
          this.timer.action(action, Date.now())
          break
        case 'show': this.windows.show(); break
        case 'hide': this.windows.hide(); break
        case 'settings': this.windows.showSettings(); break
        case 'closeSettings': if (sender === this.windows.settings) sender.close(); break
      }
    })
    ipcMain.handle('focus:menu', (event, open) => {
      const sender = allowed(event)
      return !!sender && sender === this.windows.strip && this.windows.menu(open === true)
    })
    ipcMain.on('focus:recording', (event, active) => {
      const sender = allowed(event)
      if (sender && sender === this.windows.settings && (!active || sender.isFocused())) this.setRecording(active === true)
    })
    ipcMain.handle('focus:save', (event, changes: Partial<FocusPreferences>) => {
      const sender = allowed(event)
      if (!sender || (sender !== this.options.main() && (!this.prefs.enabled || changes?.enabled !== undefined))) return '调用来源无效。'
      try {
        const next = readPreferences({ ...this.prefs, ...changes })
        const wasEnabled = this.prefs.enabled
        const persist = () => this.storage.save(next, this.windows.position)
        if (next.enabled) {
          this.setRecording(false)
          this.shortcuts.apply(next.keys, persist, this.prefs.keys)
        } else persist()
        this.prefs = next
        this.timer.configure(next)
        if (wasEnabled && !next.enabled) {
          this.stopMonitoring()
          this.closeWindows()
        } else if (!wasEnabled && next.enabled) this.startMonitoring()
        if (!next.notifications) clearTimeout(this.repeat)
        this.update()
      } catch (error) { return (error as Error).message }
    })
  }

  private setRecording(value: boolean): void {
    if (!this.prefs.enabled || value === this.recording) return
    this.recording = value
    if (value) this.shortcuts.clear()
    else { this.shortcuts.apply(this.prefs.keys); this.update() }
  }

  private onEvent(event: TimerEvent, state: TimerState): void {
    if (event !== 'tick') {
      // Idle time is reported in whole seconds. Don't count the click or shortcut
      // that entered the waiting state as the user's next input.
      if (state.status === 'waiting') this.listenAfter = Date.now() + (powerMonitor.getSystemIdleTime() === 0 ? 1000 : 0)
      void this.storage.log(event, state).catch(() => {})
      if (event === 'reset' || event === 'skip' || event === 'focus' || event === 'finish') clearTimeout(this.repeat)
    }
    const sound = timerSound(event, state, this.prefs)
    if (sound) this.options.main()?.webContents.send('focus:sound', sound, this.prefs.volume)
    if (event === 'finish' && state.phase === 'rest' && this.prefs.notifications && Notification.isSupported()) {
      this.notify(process.platform === 'win32' ? this.prefs.repeats : 1)
    }
    this.update(event)
  }

  private notify(left: number): void {
    const message = new Notification({
      title: '专注结束，该休息了', body: '休息 ' + this.prefs.rest + ' 分钟，放松一下。', icon: this.options.icon, silent: true
    })
    this.notifications.add(message)
    message.once('close', () => this.notifications.delete(message))
    message.once('failed', () => this.notifications.delete(message))
    message.once('click', () => {
      if (this.notifications.delete(message) && this.prefs.enabled) this.windows.show()
    })
    message.show()
    if (left > 1) this.repeat = setTimeout(() => this.notify(left - 1), 1000)
  }

  private update(event?: TimerEvent): void {
    const tick = event === 'tick'
    const snapshot = this.snapshot(event)
    const { timer, prefs } = snapshot
    if (!tick) this.windows.adjust(prefs.pinned && !(prefs.unpinRest && timer.phase === 'rest'), prefs.stripSize)
    for (const view of [this.options.main(), this.windows.strip, tick ? undefined : this.windows.settings]) {
      if (view && !view.isDestroyed()) view.webContents.send('focus:change', snapshot)
    }
  }

  dispose(): void {
    this.stopMonitoring()
    clearTimeout(this.moving)
    if (this.moving) this.persistPosition()
  }
}
