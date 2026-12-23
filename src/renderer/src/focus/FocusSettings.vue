<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRaw } from 'vue'
import { Check, Upload } from '@element-plus/icons-vue'
import { useTheme } from '../theme'
import type { FocusSnapshot } from '../../../shared/focus/api'
import { builtInThemes, defaultKeys, defaultPreferences, displayKey, keyFromEvent, readPreferences, reminderDuration, selectedTheme, shortcutActions, shortcutNames, themeSchema, validShortcut, type Shortcut } from '../../../shared/focus/preferences'

const props = defineProps<{ state: FocusSnapshot }>()
const api = window.focusTimer
const web = api.role === 'web'
const original = props.state.prefs
const draft = ref(structuredClone(original))
const themes = computed(() => [...builtInThemes, ...draft.value.customThemes])
const { systemDark } = useTheme()
const preview = computed(() => selectedTheme(draft.value, systemDark.value))
const tab = ref(props.state.conflicts.length ? 'keys' : 'clock')
const failure = ref('')
const recording = ref<Shortcut>()
const saving = ref(false)
const fileInput = ref<HTMLInputElement>()

function restoreDurations(): void {
  const { work, rest, reminderSeconds } = defaultPreferences()
  Object.assign(draft.value, { work, rest, reminderSeconds })
}
function record(action?: Shortcut): void {
  recording.value = action
  api.recording(!!action)
}
function capture(event: KeyboardEvent, action: Shortcut): void {
  if (event.key === 'Tab' && !event.ctrlKey && !event.altKey) return
  event.preventDefault()
  event.stopPropagation()
  if (['Control', 'Alt', 'Meta', 'Shift'].includes(event.key) || event.repeat || event.isComposing) return
  const input = event.currentTarget as HTMLInputElement
  if (event.key === 'Escape') { input.blur(); return }
  const key = keyFromEvent(event)
  if (!validShortcut(key)) { failure.value = '请按功能键或含 Ctrl、Alt、Win / Command 的组合键。'; return }
  draft.value.keys[action] = key
  failure.value = ''
  input.blur()
}

function chooseTheme(name: string): void {
  draft.value.followSystem = false
  draft.value.theme = name
}

async function importTheme(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  try {
    if (file.size > 65536) throw new Error()
    const theme = themeSchema.parse(JSON.parse(await file.text()))
    if (builtInThemes.some(item => item.name === theme.name)) {
      failure.value = '与内置主题同名，请先修改主题名称。'
      return
    }
    draft.value.customThemes = [...draft.value.customThemes.filter(item => item.name !== theme.name), theme]
    chooseTheme(theme.name)
    failure.value = ''
  } catch { failure.value = '无法导入，请选择小于 64 KB 的 NaiyouRest 主题 JSON，颜色使用六位十六进制格式。' }
}

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  failure.value = ''
  try {
    const next = readPreferences(toRaw(draft.value))
    // Do not overwrite mute/pin changes made in the strip while settings were open.
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(original[key as keyof typeof original])))
    const error = await api.save(changed)
    if (error) { failure.value = error; return }
    await api.command('closeSettings')
  } catch (error) { failure.value = (error as Error).message }
  finally { saving.value = false }
}
onBeforeUnmount(() => { if (recording.value) record() })
</script>

<template>
  <div class="focus-prefs" :class="{ desktop: !web }">
    <el-tabs v-model="tab" @tab-change="failure = ''">
      <el-tab-pane label="计时与提醒" name="clock">
        <div class="duration-head"><strong>时长设置</strong><button type="button" @click="restoreDurations">恢复默认时长</button></div>
        <div class="durations">
          <label>专注（分钟）<el-input-number v-model="draft.work" aria-label="专注时长" :min="1" :max="90" :precision="0"/></label>
          <label>休息（分钟）<el-input-number v-model="draft.rest" aria-label="休息时长" :min="1" :max="90" :precision="0"/></label>
          <label>悬浮窗到时提醒（秒）
            <el-input-number v-model="draft.reminderSeconds" aria-label="悬浮窗到时提醒时长"
              :min="reminderDuration.min" :max="reminderDuration.max" :precision="0"/>
          </label>
        </div>
        <p class="hint">修改当前回合的时长会重置本轮倒计时。</p>
        <div class="pref-line">专注结束后自动开始休息<el-switch v-model="draft.autoRest" aria-label="自动开始休息"/></div>
        <div class="pref-line">休息结束后，{{ web ? '在本页' : '' }}移动鼠标或按键自动开始专注<el-switch v-model="draft.autoWork" aria-label="操作后自动开始专注"/></div>
        <div class="pref-line">专注滴答声<el-switch v-model="draft.tickWork" aria-label="专注滴答声"/></div>
        <div class="pref-line">休息滴答声<el-switch v-model="draft.tickRest" aria-label="休息滴答声"/></div>
        <div class="pref-line">提示音量<div class="volume"><el-slider v-model="draft.volume" aria-label="提示音量"/><span>{{ draft.volume }}%</span></div></div>
        <div v-if="!web" class="pref-line">专注结束时发送桌面通知<el-switch v-model="draft.notifications" aria-label="桌面通知"/></div>
        <div v-if="api.platform === 'win32'" class="pref-line">通知次数（间隔 1 秒）<el-input-number v-model="draft.repeats" :min="1" :precision="0" size="small" :disabled="!draft.notifications" aria-label="通知次数"/></div>
      </el-tab-pane>
      <el-tab-pane :label="web ? '计时条主题' : '窗口与主题'" name="style">
        <div class="pref-line">悬浮窗大小
          <el-radio-group v-model="draft.stripSize" aria-label="悬浮窗大小" size="small">
            <el-radio-button value="large">大</el-radio-button>
            <el-radio-button value="medium">中</el-radio-button>
            <el-radio-button value="small">小</el-radio-button>
          </el-radio-group>
        </div>
        <template v-if="!web">
          <div class="pref-line">悬浮窗置顶<el-switch v-model="draft.pinned" aria-label="悬浮窗置顶"/></div>
          <div class="pref-line">休息时取消置顶<el-switch v-model="draft.unpinRest" aria-label="休息时取消置顶" :disabled="!draft.pinned"/></div>
        </template>
        <div class="pref-line">跟随系统主题<el-switch v-model="draft.followSystem" aria-label="跟随系统主题"/></div>
        <div class="duration-head"><strong>计时条主题</strong>
          <button type="button" @click="fileInput?.click()"><el-icon><Upload/></el-icon> 导入主题</button>
          <input ref="fileInput" type="file" accept=".json" hidden @change="importTheme"/>
        </div>
        <div class="theme-sample" :style="preview.colors"><i></i>专注 <strong>24:36</strong><span>{{ draft.followSystem ? '跟随系统 · ' : '' }}{{ preview.name }}</span></div>
        <div class="theme-grid">
          <button v-for="theme in themes" :key="theme.name" :style="theme.colors" :aria-label="theme.name" :title="theme.name"
            :aria-pressed="!draft.followSystem && draft.theme === theme.name" @click="chooseTheme(theme.name)">
            <i></i><i></i><el-icon v-if="!draft.followSystem && draft.theme === theme.name"><Check/></el-icon>
          </button>
        </div>
      </el-tab-pane>
      <el-tab-pane :label="web ? '页面快捷键' : '全局快捷键'" name="keys">
        <p v-if="state.conflicts.length" class="key-warning">快捷键 {{ state.conflicts.join('、') }} 不可用。请关闭占用它的程序后重新保存，或录入其他组合键。</p>
        <p class="hint">点击右侧输入框，再按下组合键。按 Esc 取消录入。</p>
        <label v-for="action in shortcutActions" :key="action" class="pref-line key-line">
          {{ shortcutNames[action] }}
          <input readonly type="text" :aria-label="shortcutNames[action]" :value="recording === action ? '请按下组合键' : displayKey(draft.keys[action])"
            @focus="record(action)" @blur="record()" @keydown="capture($event, action)"/>
        </label>
        <div class="pref-line key-line">悬浮窗内开始 / 暂停<kbd>Space</kbd></div>
        <p class="hint">{{ web ? '浏览器仅在此页面内响应快捷键。' : '使用快捷键不会显示或隐藏悬浮窗。' }}</p>
        <button class="restore" type="button" @click="draft.keys = { ...defaultKeys }; failure = ''">恢复默认快捷键</button>
      </el-tab-pane>
    </el-tabs>
    <footer>
      <span v-if="failure" role="alert">{{ failure }}</span>
      <el-button @click="api.command('closeSettings')">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存</el-button>
    </footer>
  </div>
</template>

<style scoped>
.focus-prefs { display: flex; flex-direction: column; font-size: 13px; color: var(--tf-text); }
.desktop { padding: 8px 22px 16px; height: 100dvh; }
.desktop :deep(.el-tabs) { flex: 1; min-height: 0; }
.desktop :deep(.el-tabs__content) { overflow: auto; padding: 0 4px 2px; }
.duration-head,.pref-line,.durations,.volume,.theme-sample,footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.duration-head { min-height: 32px; }
.duration-head button,.restore { background: none; color: var(--tf-link); border: none; padding: 4px 0; font-size: 12px; cursor: pointer; }
.durations { margin: 7px 0; flex-wrap: wrap; align-items: flex-end; }
.durations label { flex: 1 1 134px; min-width: 0; font-size: 12px; color: var(--tf-secondary); }
.durations .el-input-number { width: 100%; margin-top: 5px; }
.pref-line { min-height: 37px; border-bottom: 1px solid var(--tf-divider); }
.volume { width: 55%; gap: 14px; }
.volume span { min-width: 36px; text-align: right; }
.hint,.key-warning { line-height: 1.6; font-size: 12px; color: var(--tf-secondary); margin: 8px 0; }
.key-warning,footer span { color: var(--tf-deadline-overdue-text); }
.key-line { min-height: 52px; }
.key-line input { width: 52%; border: 1px solid var(--tf-border); background: var(--tf-surface-soft); color: var(--tf-text); padding: 7px; font: 13px Consolas, monospace; text-align: center; border-radius: 6px; cursor: pointer; }
.key-line input:focus { outline: 1px solid var(--tf-link); }
kbd { width: 52%; text-align: center; }
.theme-sample,.theme-grid button { background: var(--color-background); color: var(--color-foreground); border: 1px solid var(--tf-border); border-radius: 7px; }
.theme-sample { justify-content: flex-start; padding: 10px 14px; margin: 4px 0 12px; }
.theme-sample span { margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.theme-sample strong { font: 20px Consolas, monospace; }
.theme-grid { display: grid; grid-template-columns: repeat(6,minmax(0,1fr)); gap: 8px; padding: 3px; }
.theme-grid button { display: flex; justify-content: center; align-items: center; gap: 4px; height: 35px; cursor: pointer; }
.theme-grid button[aria-pressed=true] { outline: 2px solid var(--tf-link); outline-offset: 1px; }
.theme-grid button i:not(.el-icon),.theme-sample i { width: 10px; height: 10px; border-radius: 50%; background: var(--color-focus-round); }
.theme-grid button i:nth-child(2) { background: var(--color-short-round); }
footer { justify-content: flex-end; padding-top: 12px; margin-top: 6px; border-top: 1px solid var(--tf-border); }
footer .el-button { margin-left: 0; }
footer span { margin-right: auto; font-size: 12px; }
</style>
