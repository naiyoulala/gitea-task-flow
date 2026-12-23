import { defaultPreferences, keyFromEvent, readPreferences, shortcutActions } from '../../../shared/focus/preferences'
import { FocusTimer, timerSound, type Sound, type TimerEvent } from '../../../shared/focus/timer'
import { focusWindowEvent, type FocusApi, type FocusSnapshot } from '../../../shared/focus/api'

// Browser debugging is page-local. No focus data goes to the Web server.
export function webFocus(): FocusApi {
  const storage = 'gitea-task-flow.focus'
  let prefs = defaultPreferences()
  try {
    const raw = localStorage.getItem(storage)
    if (raw) prefs = readPreferences(JSON.parse(raw))
  } catch { /* First launch or unavailable storage. */ }
  const listeners = new Set<(snapshot: FocusSnapshot) => void>()
  const sounds = new Set<(sound: Sound, volume: number) => void>()
  let recording = false
  const timer = new FocusTimer(prefs, (event, state) => {
    const sound = timerSound(event, state, prefs)
    if (sound) for (const play of sounds) play(sound, prefs.volume)
    publish(event)
  })
  const snapshot = (): FocusSnapshot => ({ prefs, timer: timer.state, conflicts: [] })
  function publish(event?: TimerEvent): void {
    const update = { ...snapshot(), event }
    for (const listener of listeners) listener(update)
  }
  function activity(event: Event): void {
    if (!timer.listening || event.defaultPrevented || recording) return
    // The button's click already starts the timer, including keyboard activation.
    if (event.target instanceof Element && event.target.closest('.focus-toggle, .strip-bar button') &&
      (event.type === 'pointerdown' || (event instanceof KeyboardEvent && ['Space', 'Enter'].includes(event.code)))) return
    timer.advance(Date.now(), true)
  }
  function keydown(event: KeyboardEvent): void {
    if (recording || event.isComposing || event.repeat || event.defaultPrevented) return
    // Wait for the actual key of a chord so Ctrl+F3 cannot start and then pause.
    if (['Control', 'Shift', 'Meta', 'Alt'].includes(event.key)) return
    const key = keyFromEvent(event)
    const action = shortcutActions.find(item => key === prefs.keys[item])
    if (!action) return activity(event)
    event.preventDefault()
    timer.action(action, Date.now())
  }
  let handle: number | undefined
  function syncMonitoring(): void {
    const active = prefs.enabled && listeners.size > 0
    if (active === (handle !== undefined)) return
    if (active) {
      handle = window.setInterval(() => timer.advance(Date.now()), 250)
      window.addEventListener('keydown', keydown)
      window.addEventListener('pointermove', activity)
      window.addEventListener('pointerdown', activity)
    } else {
      window.clearInterval(handle)
      handle = undefined
      recording = false
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('pointermove', activity)
      window.removeEventListener('pointerdown', activity)
    }
  }
  return {
    role: 'web', platform: 'web',
    read: async () => snapshot(),
    command: async action => {
      if (!prefs.enabled) return
      if (action === 'show' || action === 'hide' || action === 'settings' || action === 'closeSettings') {
        window.dispatchEvent(new CustomEvent(focusWindowEvent, { detail: action }))
      } else timer.action(action, Date.now())
    },
    save: async changes => {
      let next
      try { next = readPreferences({ ...prefs, ...changes }) } catch (error) { return (error as Error).message }
      try { localStorage.setItem(storage, JSON.stringify(next)) } catch { return '无法保存，请检查浏览器存储权限。' }
      prefs = next
      timer.configure(prefs)
      syncMonitoring()
      publish()
    },
    menu: async () => false,
    recording: value => { recording = value },
    onChange(listener) {
      listeners.add(listener)
      syncMonitoring()
      return () => {
        listeners.delete(listener)
        syncMonitoring()
      }
    },
    onSound(listener) {
      sounds.add(listener)
      return () => { sounds.delete(listener) }
    }
  }
}
