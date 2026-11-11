import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { webZoomFactor } from './zoom'

const storageKey = 'gitea-task-flow.tree-width'
const dividerWidth = 6

export function usePanelResize(container: Ref<HTMLElement | undefined>) {
  const available = ref(0), preferred = ref<number>(), dragging = ref(false)
  try {
    const saved = Number(localStorage.getItem(storageKey))
    if (Number.isFinite(saved) && saved > 0 && saved <= 10000) preferred.value = saved
  } catch { /* Resizing remains available if local storage is disabled. */ }
  const maximum = computed(() => Math.max(0, available.value - dividerWidth - Math.min(420, available.value * 0.55)))
  const minimum = computed(() => Math.min(320, maximum.value))
  const clamp = (value: number) => Math.round(Math.max(minimum.value, Math.min(maximum.value, value)))
  const width = computed(() => clamp(preferred.value ?? available.value * 0.35))
  const panelStyle = computed(() => available.value ? { gridTemplateColumns: `${width.value}px ${dividerWidth}px minmax(0, 1fr)` } : undefined)
  let observer: ResizeObserver | undefined
  let active: { element: HTMLElement; pointerId: number; startX: number; startWidth: number; previous?: number } | undefined

  function persist(): void {
    try {
      if (preferred.value === undefined) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, String(preferred.value))
    } catch { /* Keep the width for this session. */ }
  }
  function finish(cancel = false): void {
    const current = active
    if (!current) return
    active = undefined
    if (cancel) preferred.value = current.previous
    else persist()
    dragging.value = false
    document.body.classList.remove('is-resizing-workspace')
    if (current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId)
    window.removeEventListener('blur', blur)
  }
  function blur(): void { finish() }
  function pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || active) return
    event.preventDefault()
    const element = event.currentTarget as HTMLElement
    element.focus({ preventScroll: true })
    active = { element, pointerId: event.pointerId, startX: event.clientX, startWidth: width.value, previous: preferred.value }
    element.setPointerCapture(event.pointerId)
    dragging.value = true
    document.body.classList.add('is-resizing-workspace')
    window.addEventListener('blur', blur)
  }
  function pointerMove(event: PointerEvent): void {
    if (!active || event.pointerId !== active.pointerId) return
    preferred.value = clamp(active.startWidth + (event.clientX - active.startX) / webZoomFactor())
  }
  function pointerUp(event: PointerEvent): void { if (active?.pointerId === event.pointerId) finish() }
  function pointerCancel(event: PointerEvent): void { if (active?.pointerId === event.pointerId) finish(true) }
  function reset(): void { finish(true); preferred.value = undefined; persist() }
  function keydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && active) { event.preventDefault(); finish(true); return }
    if (active) return
    const step = event.shiftKey ? 32 : 16
    if (event.key === 'ArrowLeft') preferred.value = clamp(width.value - step)
    else if (event.key === 'ArrowRight') preferred.value = clamp(width.value + step)
    else if (event.key === 'Home') preferred.value = minimum.value
    else if (event.key === 'End') preferred.value = maximum.value
    else if (event.key === 'Enter') reset()
    else return
    event.preventDefault(); persist()
  }
  watch(container, element => {
    observer?.disconnect()
    finish()
    if (!element) return
    const measure = () => { available.value = element.clientWidth }
    measure()
    observer = new ResizeObserver(measure)
    observer.observe(element)
  }, { flush: 'post' })
  onBeforeUnmount(() => { observer?.disconnect(); finish() })
  return { width, minimum, maximum, panelStyle, dragging, pointerDown, pointerMove, pointerUp, pointerCancel, finish, reset, keydown }
}
