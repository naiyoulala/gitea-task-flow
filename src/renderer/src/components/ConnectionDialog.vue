<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Connection, Lock, User as UserIcon } from '@element-plus/icons-vue'
import { useWorkspace, unwrap, plain } from '../store'
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; connected: []; dirty: [boolean] }>()
const store = useWorkspace(), loading = ref(false), testResult = ref('')
const form = ref({ baseUrl: '', username: '', password: '', remember: true })
const isWeb = ref(__WEB_DEV__)
const passwordHint = computed(() => store.config?.hasPassword ? '留空使用当前已保存的密码' : '输入 Gitea 登录密码')
function setBaseUrl(value: string): void { form.value.baseUrl = value }
function setUsername(value: string): void { form.value.username = value }
function setPassword(value: string): void { form.value.password = value }
function setRemember(value: string | number | boolean): void { form.value.remember = value === true }
let initial = ''
watch(() => props.modelValue, open => {
  if (!open) { form.value.password = ''; emit('dirty', false); return }
  Object.assign(form.value, { baseUrl: store.config?.baseUrl || 'http://10.52.41.10:3000', username: store.config?.username || '', password: '', remember: store.config?.remember || false })
  initial = JSON.stringify(form.value); testResult.value = ''
})
watch(form, () => emit('dirty', props.modelValue && JSON.stringify(form.value) !== initial), { deep: true })
async function close(done: () => void): Promise<void> {
  if (loading.value) return
  if (JSON.stringify(form.value) === initial) { done(); return }
  try { await ElMessageBox.confirm('连接配置尚未保存，是否保存并连接？', '未保存的配置', { confirmButtonText: '保存并连接', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await run(true)) done() }
  catch (action) { if (action === 'cancel') { emit('dirty', false); done() } }
}
async function run(save: boolean): Promise<boolean> {
  if (loading.value) return false
  loading.value = true; testResult.value = ''
  try {
    if (save) {
      const data = unwrap(await window.taskflow.connect(plain(form.value)))
      store.clear(); store.user = data.user; store.repositories = data.repositories; store.config = data.config
      if (data.warning) ElMessage.warning(data.warning)
      form.value.password = ''; emit('dirty', false); emit('update:modelValue', false); emit('connected')
      ElMessage.success('已连接 Gitea')
    } else { const user = unwrap(await window.taskflow.testConnection(plain(form.value))); testResult.value = `连接成功 · ${user.full_name || user.login}` }
    return true
  } catch (error) { ElMessage.error((error as Error).message); return false }
  finally { loading.value = false }
}
</script>
<template>
  <el-dialog :model-value="modelValue" title="连接 Gitea" width="510px" :before-close="close" :close-on-click-modal="false" :close-on-press-escape="!loading" :show-close="!loading" @update:model-value="emit('update:modelValue', $event)">
    <p class="dialog-description">连接你的团队仓库，将分散的工作整理成清晰的项目视图。</p>
    <el-form label-position="top" @submit.prevent="run(true)">
      <el-form-item label="服务地址"><el-input :model-value="form.baseUrl" @update:model-value="setBaseUrl" :prefix-icon="Connection" placeholder="http://gitea.example.com" :disabled="loading" /></el-form-item>
      <el-form-item label="登录账号"><el-input :model-value="form.username" @update:model-value="setUsername" :prefix-icon="UserIcon" autocomplete="username" :disabled="loading" /></el-form-item>
      <el-form-item label="密码"><el-input :model-value="form.password" @update:model-value="setPassword" :prefix-icon="Lock" type="password" show-password autocomplete="current-password" :placeholder="passwordHint" :disabled="loading" /></el-form-item>
      <p v-if="isWeb" class="dialog-description">Web 调试模式：密码仅保留在开发进程内存中，停止服务后清除。</p>
      <el-checkbox v-else :model-value="form.remember" @update:model-value="setRemember" :disabled="loading">记住密码（使用系统加密存储）</el-checkbox>
    </el-form>
    <el-alert v-if="testResult" :title="testResult" type="success" :closable="false" class="mt" />
    <template #footer><el-button :loading="loading" @click="run(false)">测试连接</el-button><el-button type="primary" :loading="loading" @click="run(true)">保存并连接</el-button></template>
  </el-dialog>
</template>
