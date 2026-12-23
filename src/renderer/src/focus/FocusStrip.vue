<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MoreFilled, RefreshLeft, DArrowRight, MuteNotification, Bell, BellFilled, Top, Setting, Hide, Check } from '@element-plus/icons-vue'
import { stripDimensions, stripWidth, stripHeight, stripMenuGap, type FocusSnapshot } from '../../../shared/focus/api'
import { displayKey, reminderDuration, selectedTheme, type FocusPreferences } from '../../../shared/focus/preferences'
import { formatTime, phaseLabel, timerLabel, toggleLabel, type Phase } from '../../../shared/focus/timer'
import { webZoomFactor } from '../zoom'
import { useTheme } from '../theme'

const props = defineProps<{ state: FocusSnapshot }>()
const api = window.focusTimer
const web = api.role === 'web'
const timer = computed(() => props.state.timer)
const prefs = computed(() => props.state.prefs)
const { systemDark } = useTheme()
const palette = computed(() => selectedTheme(prefs.value, systemDark.value).colors)
const size = computed(() => stripDimensions(prefs.value.stripSize ?? 'medium'))
const dimensions = computed(() => ({
  width: stripWidth + 'px', '--strip-height': stripHeight + 'px', '--menu-gap': stripMenuGap + 'px',
  '--strip-scale': size.value.scale
}))
const opened = ref(false), above = ref(false)
const root = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>()
const warning = ref('')
const reminder = ref<{ phase: Phase; period: string; cycles: number }>()
let reminderTimeout: number | undefined
function clearReminder(): void {
  window.clearTimeout(reminderTimeout)
  reminder.value = undefined
}
watch(() => props.state.event, event => {
  if (event === 'finish' && !document.hidden) {
    clearReminder()
    // The timer has already entered the next phase. Its automatic start and
    // subsequent ticks should keep the current reminder visible.
    const duration = (prefs.value.reminderSeconds ?? reminderDuration.default) * 1000
    // Fit whole shake cycles into the selected duration, ending at rest.
    const cycles = Math.round(duration / 1600)
    reminder.value = { phase: timer.value.phase === 'rest' ? 'work' : 'rest', period: duration / cycles + 'ms', cycles }
    reminderTimeout = window.setTimeout(clearReminder, duration)
  } else if (event === 'reset' || event === 'skip' || event === 'focus' || event === 'pause') {
    clearReminder()
  }
})
const position = ref({ x: 0, y: 0 })
let dragging: { x: number; y: number } | undefined
function place(x: number, y: number): void {
  const zoom = webZoomFactor()
  position.value = {
    x: Math.max(0, Math.min(x, window.innerWidth / zoom - size.value.width)),
    y: Math.max(0, Math.min(y, window.innerHeight / zoom - size.value.height))
  }
}
function restore(): void {
  const zoom = webZoomFactor()
  let x = window.innerWidth / zoom - size.value.width - 16, y = 72
  try {
    const saved = JSON.parse(localStorage.getItem('gitea-task-flow.focus-position') || '{}')
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) { x = saved.x; y = saved.y }
  } catch { /* Use the default location. */ }
  place(x, y)
}
function startDrag(event: PointerEvent): void {
  if (!web || event.button !== 0) return
  dragging = { x: event.clientX / webZoomFactor() - position.value.x, y: event.clientY / webZoomFactor() - position.value.y }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  void menu(false)
}
function drag(event: PointerEvent): void {
  if (dragging) place(event.clientX / webZoomFactor() - dragging.x, event.clientY / webZoomFactor() - dragging.y)
}
function stopDrag(): void {
  if (!dragging) return
  dragging = undefined
  try { localStorage.setItem('gitea-task-flow.focus-position', JSON.stringify(position.value)) } catch { /* Session only. */ }
}
let sequence = 0
async function menu(open: boolean): Promise<void> {
  const id = ++sequence
  if (!open) { opened.value = false; warning.value = '' }
  const flip = web ? position.value.y + size.value.height / 2 > window.innerHeight / webZoomFactor() / 2 : await api.menu(open)
  if (sequence !== id) return
  above.value = flip
  opened.value = open
}
async function leave(command: 'settings' | 'hide'): Promise<void> {
  await menu(false)
  await api.command(command)
}
async function change(patch: Partial<FocusPreferences>): Promise<void> {
  warning.value = await api.save(patch) || ''
}
function outside(event: Event): void {
  if (opened.value && !root.value?.contains(event.target as Node)) void menu(false)
}
function blur(): void { if (opened.value) void menu(false) }
function keys(event: KeyboardEvent): void {
  if (event.key === 'Escape' && opened.value) {
    event.preventDefault()
    void menu(false).then(() => trigger.value?.focus())
  }
  if (event.code !== 'Space' || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
  if (web && !root.value?.contains(event.target as Node)) return
  if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true],.strip-actions')) return
  event.preventDefault()
  if (!event.repeat) void api.command('toggle')
}
function resize(): void {
  if (web) place(position.value.x, position.value.y)
  blur()
}
watch(() => size.value.scale, resize)
function visibility(): void {
  if (document.hidden) { clearReminder(); blur() }
}
onMounted(() => {
  if (web) {
    restore()
    window.addEventListener('resize', resize)
    void nextTick(() => root.value?.focus())
  }
  window.addEventListener('pointerdown', outside)
  window.addEventListener('blur', blur)
  // Consume Space before the page-level automatic start listener.
  window.addEventListener('keydown', keys, true)
  document.addEventListener('visibilitychange', visibility)
})
onBeforeUnmount(() => {
  clearReminder()
  window.removeEventListener('resize', resize)
  window.removeEventListener('pointerdown', outside)
  window.removeEventListener('blur', blur)
  window.removeEventListener('keydown', keys, true)
  document.removeEventListener('visibilitychange', visibility)
})
</script>

<template>
  <section ref="root" class="focus-strip" :class="{ web, above }" tabindex="-1" aria-label="专注计时条"
    :style="[palette, dimensions, web ? { left: position.x / size.scale + 'px', top: position.y / size.scale + 'px' } : {}]">
    <div class="strip-bar" :class="{ finished: reminder, 'rest-finished': reminder?.phase === 'rest' }"
      :style="reminder && { '--period': reminder.period, '--cycles': reminder.cycles }">
      <button type="button" class="strip-toggle" :class="timer.phase" :aria-label="toggleLabel(timer)"
        :title="toggleLabel(timer) + '（Space）'" @click="api.command('toggle')">
        <svg viewBox="0 0 28 28" fill="currentColor" aria-hidden="true">
          <circle cx="14" cy="14" r="12" fill-opacity=".08" stroke="currentColor" stroke-opacity=".2" stroke-width="2"/>
          <circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
            pathLength="100" :stroke-dasharray="(timer.seconds / timer.total * 100) + ' 100'" transform="rotate(-90 14 14)"/>
          <path v-if="timer.status === 'running'" d="M11.5 10.5v7m5-7v7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>
          <path v-else d="M11 10.5q0-1.7 1.5-.9l6 3.5q1.5.9 0 1.8l-6 3.5q-1.5.8-1.5-.9z"/>
        </svg>
      </button>
      <div class="strip-time" :title="timerLabel(timer)" @pointerdown="startDrag" @pointermove="drag" @lostpointercapture="stopDrag">
        <div v-if="reminder" :key="reminder.phase" class="strip-reminder">
          <div role="status"><el-icon aria-hidden="true"><BellFilled/></el-icon>{{ reminder.phase === 'work' ? '专注结束' : '休息结束' }}</div>
          <small>{{ timer.status === 'waiting' ? '等待操作' : phaseLabel(timer) }} {{ formatTime(timer.seconds) }}</small>
        </div>
        <template v-else>
          <span>{{ timer.status === 'paused' ? '暂停' : timer.status === 'waiting' ? '等待' : phaseLabel(timer) }}</span>
          <strong>{{ formatTime(timer.seconds) }}</strong>
        </template>
      </div>
      <button ref="trigger" type="button" aria-label="更多操作" :aria-expanded="opened" :class="{ problem: state.conflicts.length }" @click="menu(!opened)">
        <el-icon><MoreFilled/></el-icon>
      </button>
    </div>
    <div v-if="opened" class="strip-actions" role="group" aria-label="倒计时操作">
      <button @click="api.command('reset')"><el-icon><RefreshLeft/></el-icon>重置当前回合<small :title="displayKey(prefs.keys.reset)">{{ displayKey(prefs.keys.reset) }}</small></button>
      <button @click="api.command('skip')"><el-icon><DArrowRight/></el-icon>跳过当前回合</button>
      <div class="strip-volume">
        <button @click="change({ volume: prefs.volume ? 0 : 100 })"><el-icon><Bell v-if="prefs.volume"/><MuteNotification v-else/></el-icon>{{ prefs.volume ? '静音' : '取消静音' }}</button>
        <input type="range" min="0" max="100" aria-label="音量" :value="prefs.volume" @change="change({ volume: Number(($event.target as HTMLInputElement).value) })"/>
      </div>
      <button v-if="!web" :aria-pressed="prefs.pinned" @click="change({ pinned: !prefs.pinned })"><el-icon><Top/></el-icon>窗口置顶<el-icon v-if="prefs.pinned" class="checked"><Check/></el-icon></button>
      <button @click="leave('settings')"><el-icon><Setting/></el-icon>倒计时设置<small v-if="state.conflicts.length">快捷键冲突</small></button>
      <button @click="leave('hide')"><el-icon><Hide/></el-icon>隐藏悬浮窗</button>
      <div v-if="warning" role="alert">{{ warning }}</div>
    </div>
  </section>
</template>

<style scoped>
.focus-strip {
  --menu-offset: calc(var(--strip-height) + var(--menu-gap));
  --edge: color-mix(in srgb, var(--color-foreground) 13%, transparent);
  zoom: var(--strip-scale); height: calc(100vh / var(--strip-scale));
  display: flex; flex-direction: column; gap: var(--menu-gap);
  color: var(--color-foreground); font-size: 12px; user-select: none; outline: none;
}
.focus-strip.above { flex-direction: column-reverse; }
.focus-strip.web { position: fixed; z-index: 2000; height: var(--strip-height); }
.strip-bar,.strip-actions { background: var(--color-background); box-shadow: inset 0 0 0 1px var(--edge); }
.web .strip-bar,.web .strip-actions { box-shadow: inset 0 0 0 1px var(--edge), 0 3px 12px #101b3426; }
/* The visible ring is 24px wide and the dots are 14px. Balance the outer
   margins, then center the text between their inner edges. */
.strip-bar {
  height: var(--strip-height); flex: none; padding: 0 2.5px 0 7.5px; border-radius: 22px;
  display: flex; align-items: center;
}
.strip-time {
  flex: 1; height: 100%; display: flex; align-items: center; justify-content: center;
  padding-left: 5px; gap: 7px; white-space: nowrap; -webkit-app-region: drag;
}
.web .strip-time { cursor: move; touch-action: none; -webkit-app-region: no-drag; }
.strip-time > span,.strip-time > strong { position: relative; top: -.05em; }
.strip-time span { opacity: .76; font-weight: 500; }
.strip-time strong { font: 600 19px/1 'Segoe UI', system-ui, sans-serif; font-variant-numeric: tabular-nums; }
.focus-strip button {
  color: inherit; display: flex; align-items: center; border: 0; background: none;
  padding: 0; font: inherit; cursor: pointer; -webkit-app-region: no-drag;
}
.focus-strip button:hover,.strip-bar button[aria-expanded=true] { background: color-mix(in srgb, currentColor 10%, transparent); }
.focus-strip button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.strip-bar button {
  flex: none; width: 30px; height: 30px; justify-content: center; position: relative;
  border-radius: 50%; font-size: 16px;
}
.strip-bar .strip-toggle { color: var(--color-focus-round); }
.strip-bar .strip-toggle.rest { color: var(--color-short-round); }
.strip-toggle svg { width: 26px; height: 26px; }
.strip-bar button:active svg { transform: scale(.92); }
.strip-bar .el-icon { opacity: .7; }
.strip-bar.finished {
  --signal: #be2040;
  --highlight: #df460b;
  color: white;
  background-color: var(--signal);
  background-image: linear-gradient(110deg, var(--signal) 32%, var(--highlight) 47%, #ffffff40 50%, var(--highlight) 53%, var(--signal) 68%);
  background-size: 300% 100%;
  box-shadow: inset 0 0 0 1px #ffffff80;
  animation: finish-pulse var(--period) ease-in-out var(--cycles);
}
.strip-bar.rest-finished { --signal: #005caa; --highlight: #00816e; }
.strip-bar.finished .strip-toggle { color: inherit; }
.strip-reminder { text-align: center; }
.strip-reminder [role=status] { display: flex; align-items: center; justify-content: center; gap: 5px; font-size: 14px; font-weight: 700; line-height: 18px; }
.strip-reminder .el-icon { font-size: 18px; opacity: 1; transform-origin: 50% 20%; animation: finish-bell var(--period) ease-in-out var(--cycles); }
.strip-reminder small { display: block; font-size: 11px; line-height: 14px; font-variant-numeric: tabular-nums; }
/* Pull in before each shake so the pill stays inside the transparent native window. */
@keyframes finish-pulse {
  0% { transform: none; background-position: 100% 0; }
  8%,24% { transform: translateX(-11px) scale(.85) rotate(-2deg); }
  16%,32% { transform: translateX(11px) scale(.85) rotate(2deg); }
  40% { transform: translateX(-6px) scale(.91) rotate(-1deg); }
  48% { transform: translateX(3px) scale(.95); }
  56%,100% { transform: none; }
  95%,100% { background-position: 0 0; }
}
@keyframes finish-bell {
  0%,64%,100% { transform: rotate(0); }
  8%,24%,40% { transform: rotate(36deg); }
  16%,32%,48% { transform: rotate(-36deg); }
  56% { transform: rotate(14deg); }
}
.strip-bar button.problem::after { content: ''; position: absolute; right: 3px; top: 3px; width: 6px; height: 6px; background: var(--color-focus-round); border-radius: 50%; }
.strip-actions { width: 100%; padding: 5px; border-radius: 12px; overflow: auto; }
.web .strip-actions { position: absolute; right: 0; top: var(--menu-offset); max-height: calc(var(--app-viewport-height, 100vh) / var(--strip-scale) / 2 - var(--menu-offset)); }
.web.above .strip-actions { top: auto; bottom: var(--menu-offset); }
.strip-actions button { height: 32px; width: 100%; padding: 0 6px; gap: 6px; white-space: nowrap; border-radius: 7px; }
.strip-actions .el-icon { font-size: 14px; flex-shrink: 0; }
.strip-actions small,.checked { margin-left: auto; }
.strip-actions small { font-size: 10px; opacity: .75; overflow: hidden; text-overflow: ellipsis; }
.checked { color: var(--color-accent); }
.strip-volume { display: flex; align-items: center; gap: 4px; margin: 4px 0; }
.strip-volume button { width: auto; }
.strip-volume input { min-width: 0; flex: 1; accent-color: var(--color-accent); margin: 0 6px 0 0; }
</style>
