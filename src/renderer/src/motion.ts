import { ref, watch } from 'vue'
import type { MotionPreference } from '../../shared/types'

const storageKey = 'gitea-task-flow.motion'
export const motionPreference = ref<MotionPreference>('system')

export function setMotion(value: MotionPreference): void {
  motionPreference.value = value
  try { localStorage.setItem(storageKey, value) } catch { /* Keep the setting for this session. */ }
}

function restore(value: string | null): void {
  motionPreference.value = value === 'on' || value === 'off' ? value : 'system'
}

export function initializeMotion(): void {
  try { restore(localStorage.getItem(storageKey)) } catch { restore(null) }
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  function apply(): void {
    const mode = motionPreference.value
    document.documentElement.classList.toggle('reduced-motion', mode === 'off' || (mode === 'system' && media.matches))
  }
  function sync(event: StorageEvent): void {
    if (event.key !== storageKey && event.key !== null) return
    restore(event.newValue)
  }
  const stop = watch(motionPreference, apply, { immediate: true })
  media.addEventListener('change', apply)
  window.addEventListener('storage', sync)
  if (import.meta.hot) import.meta.hot.dispose(() => {
    stop()
    media.removeEventListener('change', apply)
    window.removeEventListener('storage', sync)
  })
}
