<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'

const saving = defineModel<boolean>('saving', { required: true })
const enabled = ref<boolean>()
const api = window.focusTimer

onMounted(async () => {
  if (!api) return
  try { enabled.value = (await api.read()).prefs.enabled }
  catch { ElMessage.error('无法读取专注倒计时设置。') }
})

async function change(value: boolean | string | number): Promise<void> {
  if (typeof value !== 'boolean' || saving.value) return
  saving.value = true
  try {
    const error = await api.save({ enabled: value })
    if (error) { ElMessage.error(error); return }
    enabled.value = value
  } catch { ElMessage.error('无法保存专注倒计时设置。') }
  finally { saving.value = false }
}
</script>

<template>
  <div v-if="enabled !== undefined" class="focus-switch">
    <label for="focus-enabled">专注倒计时</label>
    <el-switch id="focus-enabled" aria-label="专注倒计时" :model-value="enabled" :loading="saving" @update:model-value="change"/>
    <p v-if="enabled">关闭会结束当前回合，隐藏计时条并停用快捷键和提醒。</p>
  </div>
</template>

<style scoped>
.focus-switch { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 8px; font-size: 13px; color: var(--tf-text); }
.focus-switch p { grid-column: 1 / -1; margin: 0; font-size: 12px; color: var(--tf-muted); }
</style>
