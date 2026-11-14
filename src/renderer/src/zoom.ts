import { readonly, ref } from 'vue'
import { isZoomPercent, parseZoomPreference, zoomOptions, zoomStorageKey } from '../../shared/zoom'

const percent = ref(100)
const changing = ref(false)

// CSS zoom is the Web preview equivalent of Electron's native page zoom.
export function webZoomFactor(): number { return __WEB_APP__ ? percent.value / 100 : 1 }
export function applyWebZoom(value: number): void {
  document.documentElement.style.zoom = String(value / 100)
  document.documentElement.style.setProperty('--app-viewport-height', `calc(100vh / ${value / 100})`)
}
export async function initializeZoom(): Promise<void> {
  let saved = 100
  try { saved = parseZoomPreference(localStorage.getItem(zoomStorageKey)) } catch { /* Use the default. */ }
  const result = await window.taskflow.setZoom(saved)
  if (result.ok) percent.value = saved
}
async function setZoom(value: number): Promise<void> {
  if (!isZoomPercent(value) || changing.value) return
  changing.value = true
  try {
    const result = await window.taskflow.setZoom(value)
    if (!result.ok) throw new Error(result.error.message)
    percent.value = value
    try { localStorage.setItem(zoomStorageKey, String(value)) }
    catch { throw new Error('缩放已生效，但无法保存设置，请检查本地存储权限。') }
  } finally { changing.value = false }
}
export function useZoom() { return { percent: readonly(percent), changing: readonly(changing), zoomOptions, setZoom } }
