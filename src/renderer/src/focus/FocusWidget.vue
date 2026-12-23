<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Aim, VideoPause, WarningFilled } from '@element-plus/icons-vue'
import { focusWindowEvent, type FocusSnapshot } from '../../../shared/focus/api'
import { formatTime, phaseLabel, timerLabel, toggleLabel, type Sound } from '../../../shared/focus/timer'
import { defaultPreferences, displayKey } from '../../../shared/focus/preferences'
import { motionPreference } from '../motion'
import FocusStrip from './FocusStrip.vue'
import FocusSettings from './FocusSettings.vue'

const api = window.focusTimer
const web = api?.role === 'web'
const header = web || api?.role === 'workspace'
// The native strip has its own isolated storage partition.
if (api?.role === 'workspace') watch(motionPreference, mode => api.setMotion?.(mode), { immediate: true })
const state = shallowRef<FocusSnapshot>({
  timer: { phase: 'work', status: 'ready', seconds: 1800, total: 1800 }, prefs: defaultPreferences(), conflicts: []
})
const ready = ref(false)
const timer = computed(() => state.value.timer)
const action = computed(() => toggleLabel(timer.value) + phaseLabel(timer.value))
const toggleTitle = computed(() => {
  const key = displayKey(state.value.prefs.keys.toggle)
  return state.value.conflicts.includes(key) ? action.value : action.value + '（' + key + '）'
})
const conflict = computed(() => state.value.conflicts.length ? '快捷键不可用 ' + state.value.conflicts.join('、') + '，右键调整设置' : '')
const title = computed(() => [timerLabel(timer.value), formatTime(timer.value.seconds), conflict.value || '点击打开悬浮窗，右键设置'].join(' · '))
const strip = ref(false)
const settings = ref(false)
function webWindow(event: Event): void {
  switch ((event as CustomEvent).detail) {
    case 'show': strip.value = true; break
    case 'hide': strip.value = false; break
    case 'settings': settings.value = true; break
    case 'closeSettings': settings.value = false; break
  }
}

const tracks: Partial<Record<Sound, HTMLAudioElement>> = {}
function play(sound: Sound, volume: number): void {
  if (!state.value.prefs.enabled) return
  const names = { work: 'alert-work', rest: 'alert-short-break', tick: 'tick' }
  const audio = tracks[sound] ??= new Audio('./focus/' + names[sound] + '.mp3')
  audio.volume = volume / 100
  audio.currentTime = 0
  void audio.play().catch(() => {})
}

let unsubscribe: (() => void) | undefined
let silence: (() => void) | undefined
function receive(value: FocusSnapshot): void {
  if (api.role === 'strip' && value.motion) motionPreference.value = value.motion
  if (!value.prefs.enabled) {
    strip.value = false
    settings.value = false
    for (const audio of Object.values(tracks)) audio.pause()
  }
  state.value = value
  ready.value = true
}
onMounted(async () => {
  if (!api) return
  unsubscribe = api.onChange(receive)
  if (header) silence = api.onSound(play)
  if (web) window.addEventListener(focusWindowEvent, webWindow)
  const initial = await api.read()
  if (!ready.value) receive(initial)
})
onBeforeUnmount(() => {
  unsubscribe?.()
  silence?.()
  for (const audio of Object.values(tracks)) audio.pause()
  window.removeEventListener(focusWindowEvent, webWindow)
})
</script>

<template>
  <template v-if="header && ready && state.prefs.enabled">
    <div class="focus-controls" :class="[timer.status, timer.phase]" @contextmenu.prevent="api.command('settings')">
      <button type="button" class="focus-clock" aria-label="专注倒计时" :title="title" :aria-description="title" @click="api.command('show')">
        <el-icon v-if="timer.status === 'paused'" aria-hidden="true"><VideoPause/></el-icon>
        <span v-else-if="timer.status === 'waiting'">等待</span>
        <el-icon v-else-if="timer.phase === 'work'" aria-hidden="true"><Aim/></el-icon>
        <span v-else>休息</span>
        <strong>{{ formatTime(timer.seconds) }}</strong>
        <el-icon v-if="conflict" class="conflict"><WarningFilled/></el-icon>
      </button>
      <button type="button" class="focus-toggle" :aria-label="action" :title="toggleTitle" @click="api.command('toggle')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" :d="timer.status === 'running' ? 'M6 4h4v16H6zm8 0h4v16h-4z' : 'M6 3l14 9L6 21z'"/></svg>
      </button>
    </div>
    <Teleport v-if="web" to="body">
      <FocusStrip v-if="strip" :state="state"/>
      <el-dialog v-model="settings" title="倒计时设置" width="490px" align-center class="web-focus-dialog" destroy-on-close>
        <FocusSettings v-if="settings" :state="state"/>
      </el-dialog>
    </Teleport>
  </template>
  <FocusStrip v-else-if="ready && api?.role === 'strip'" :state="state"/>
  <FocusSettings v-else-if="ready && api?.role === 'settings'" :state="state"/>
</template>

<style>
html.focus-strip-window,html.focus-strip-window body { background: transparent; overflow: hidden; }
html.focus-settings-window { background: var(--tf-surface); }
.web-focus-dialog .el-dialog__header { padding-bottom: 8px; }
.web-focus-dialog .el-dialog__body { max-height: calc(100dvh - 115px); overflow: auto; }
.focus-controls {
  color: var(--tf-link); background: color-mix(in srgb, currentColor 9%, var(--tf-surface));
  border-radius: 20px; height: 32px; display: inline-flex; align-items: center; flex-shrink: 0;
}
.focus-controls button {
  color: inherit; background: transparent; border: 0; display: inline-flex; align-items: center;
  height: 100%; cursor: pointer; font: inherit; white-space: nowrap;
}
.focus-controls button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.focus-controls button:focus-visible { outline: 2px solid var(--tf-link); outline-offset: -2px; }
.focus-controls .focus-clock { padding: 0 8px 0 11px; gap: 6px; font-size: 13px; border-radius: 20px 0 0 20px; }
.focus-controls .focus-toggle { width: 32px; padding: 0 2px 0 0; font-size: 17px; border-radius: 0 20px 20px 0; justify-content: center; position: relative; }
.focus-toggle::before { content: ''; position: absolute; left: 0; height: 15px; width: 1px; background: currentColor; opacity: .25; }
.focus-clock .el-icon { font-size: 16px; }
.focus-clock strong { font: 600 15px/1 'Segoe UI', sans-serif; font-variant-numeric: tabular-nums; }
.focus-controls.ready { color: var(--tf-secondary); }
.focus-controls.rest { color: var(--tf-new-text); }
.focus-controls.paused,.focus-controls.waiting,.focus-clock .conflict { color: light-dark(#985508,#ffc273); }
@media (max-width: 1250px) {
  .focus-clock span { display: none; }
  .focus-controls .focus-clock { padding: 0 6px 0 8px; gap: 4px; }
  .focus-controls .focus-toggle { width: 28px; }
}
@media (max-width: 760px) {
  .focus-controls .focus-clock { padding: 0 4px 0 6px; gap: 3px; }
  .focus-clock .el-icon { font-size: 14px; }
  .focus-controls .focus-toggle { width: 26px; }
  .app-header:not(.with-workspace) { gap: 8px; padding: 0 10px; }
  .app-header:not(.with-workspace) .header-right { gap: 6px; }
  .app-header:not(.with-workspace) :is(.header-separator,.workspace-label,.brand>div) { display: none; }
}
</style>
