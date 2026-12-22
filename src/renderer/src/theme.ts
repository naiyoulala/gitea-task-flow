import { computed, readonly, ref } from 'vue'

export type ThemePreference = 'light' | 'dark' | 'system'
const storageKey = 'gitea-task-flow.theme'
const preference = ref<ThemePreference>('system')
const systemDark = ref(false)
const resolvedTheme = computed(() => preference.value === 'system' ? (systemDark.value ? 'dark' : 'light') : preference.value)
let initialized = false
let cleanup: (() => void) | undefined

function valid(value: unknown): value is ThemePreference { return value === 'light' || value === 'dark' || value === 'system' }
function apply(): void {
  document.documentElement.classList.toggle('dark', resolvedTheme.value === 'dark')
  document.documentElement.dataset.theme = resolvedTheme.value
  document.documentElement.style.colorScheme = resolvedTheme.value
}
export function initializeTheme(): void {
  if (initialized) return
  initialized = true
  try { const stored = localStorage.getItem(storageKey); preference.value = valid(stored) ? stored : 'system' } catch { preference.value = 'system' }
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  systemDark.value = media.matches
  const onSystemChange = (event: MediaQueryListEvent) => { systemDark.value = event.matches; apply() }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey && event.key !== null) return
    preference.value = valid(event.newValue) ? event.newValue : 'system'; apply()
  }
  media.addEventListener('change', onSystemChange)
  window.addEventListener('storage', onStorage)
  cleanup = () => { media.removeEventListener('change', onSystemChange); window.removeEventListener('storage', onStorage); initialized = false }
  apply()
}
export function setTheme(value: ThemePreference): void {
  if (!valid(value)) return
  preference.value = value
  try { localStorage.setItem(storageKey, value) } catch { /* The selection still works when storage is unavailable. */ }
  apply()
}
export function useTheme() { return { preference: readonly(preference), systemDark: readonly(systemDark), resolvedTheme, setTheme } }
if (import.meta.hot) import.meta.hot.dispose(() => cleanup?.())
