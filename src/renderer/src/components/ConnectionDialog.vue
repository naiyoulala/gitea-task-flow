<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Connection, Folder, Lock, User as UserIcon } from '@element-plus/icons-vue'
import type { Repository } from '../../../shared/types'
import { useWorkspace, unwrap, plain } from '../store'
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; connected: []; dirty: [boolean] }>()
const store = useWorkspace(), loading = ref(false), testResult = ref('')
const form = ref({ baseUrl: '', username: '', password: '', remember: false, repository: '', selectedRepositories: [] as string[] })
const isWeb = ref(__WEB_DEV__), repositories = ref<Repository[]>([])
const locked = computed(() => !!store.user)
const canSave = computed(() => !locked.value && form.value.selectedRepositories.length > 0 && form.value.selectedRepositories.every(name => repositories.value.some(repo => repo.full_name === name)))
const passwordHint = computed(() => store.config?.hasPassword ? '留空使用当前已保存的密码' : '输入 Gitea 登录密码')
function invalidate(): void { repositories.value = []; form.value.repository = ''; form.value.selectedRepositories = []; testResult.value = '' }
function setBaseUrl(value: string): void { if (form.value.baseUrl !== value) { form.value.baseUrl = value; invalidate() } }
function setUsername(value: string): void { if (form.value.username !== value) { form.value.username = value; invalidate() } }
function setPassword(value: string): void { if (form.value.password !== value) { form.value.password = value; invalidate() } }
function setRemember(value: string | number | boolean): void { form.value.remember = value === true }
function setRepository(value: string[]): void { form.value.selectedRepositories = value; form.value.repository = value[0] || '' }
let initial = ''
watch(() => props.modelValue, open => {
  if (!open) { form.value.password = ''; emit('dirty', false); return }
  Object.assign(form.value, { baseUrl: store.config?.baseUrl || 'http://10.52.41.10:3000', username: store.config?.username || '', password: '', remember: store.config?.remember || false, repository: locked.value ? store.config?.repository || '' : '' })
  form.value.selectedRepositories = locked.value ? store.config?.selectedRepositories || [store.config?.repository || ''] : []; repositories.value = locked.value ? store.repositories : []
  initial = JSON.stringify(form.value); testResult.value = ''
})
watch(form, () => emit('dirty', props.modelValue && !locked.value && JSON.stringify(form.value) !== initial), { deep: true })
async function close(done: () => void): Promise<void> {
  if (loading.value) return
  if (locked.value || JSON.stringify(form.value) === initial) { done(); return }
  if (!canSave.value) {
    try { await ElMessageBox.confirm('连接配置尚未完成，是否放弃修改？', '未保存的配置', { confirmButtonText: '放弃修改', cancelButtonText: '继续填写' }); emit('dirty', false); done() } catch { /* Keep editing. */ }
    return
  }
  try { await ElMessageBox.confirm('连接配置尚未保存，是否保存并进入所选仓库？', '未保存的配置', { confirmButtonText: '保存并进入', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await run(true)) done() }
  catch (action) { if (action === 'cancel') { emit('dirty', false); done() } }
}
async function run(save: boolean): Promise<boolean> {
  if (loading.value || locked.value) return false
  if (save && !canSave.value) { ElMessage.info('请先测试连接，然后选择仓库。'); return false }
  loading.value = true; testResult.value = ''
  try {
    if (save) {
      const data = unwrap(await window.taskflow.connect(plain(form.value)))
      store.clear(); store.user = data.user; store.repositories = data.repositories; store.config = data.config
      if (data.warning) ElMessage.warning(data.warning)
      form.value.password = ''; emit('dirty', false); emit('update:modelValue', false); emit('connected')
      ElMessage.success('已连接 Gitea')
    } else {
      const data = unwrap(await window.taskflow.testConnection(plain(form.value)))
      repositories.value = data.repositories
      const preferred = form.value.repository || store.config?.repository || 'admin/CFSU_DOC'
      form.value.repository = data.repositories.find(repo => repo.full_name === preferred)?.full_name || (data.repositories.length === 1 ? data.repositories[0].full_name : '')
      form.value.selectedRepositories = (store.config?.selectedRepositories || [form.value.repository]).filter(name => data.repositories.some(repo => repo.full_name === name))
      testResult.value = `连接成功 · ${data.user.full_name || data.user.login} · ${data.repositories.length} 个可用仓库`
      if (!data.repositories.length) ElMessage.warning('当前账号没有可访问且启用工作内容的仓库。')
    }
    return true
  } catch (error) { if (!save) invalidate(); ElMessage.error((error as Error).message); return false }
  finally { loading.value = false }
}
</script>
<template>
  <el-dialog :model-value="modelValue" title="连接 Gitea" width="510px" :before-close="close" :close-on-click-modal="false" :close-on-press-escape="!loading" :show-close="!loading" @update:model-value="emit('update:modelValue', $event)">
    <p class="dialog-description">验证登录账号，选择本次工作使用的仓库。</p>
    <el-form label-position="top" @submit.prevent="run(true)">
      <el-form-item label="服务地址"><el-input :model-value="form.baseUrl" @update:model-value="setBaseUrl" :prefix-icon="Connection" placeholder="http://gitea.example.com" :disabled="loading || locked" /></el-form-item>
      <el-form-item label="登录账号"><el-input :model-value="form.username" @update:model-value="setUsername" :prefix-icon="UserIcon" autocomplete="username" :disabled="loading || locked" /></el-form-item>
      <el-form-item v-if="!locked" label="密码"><el-input :model-value="form.password" @update:model-value="setPassword" :prefix-icon="Lock" type="password" show-password autocomplete="current-password" :placeholder="passwordHint" :disabled="loading" /></el-form-item>
      <el-form-item label="Git 仓库" required><el-select :model-value="form.selectedRepositories" @update:model-value="setRepository" multiple :reserve-keyword="false" filterable :disabled="loading || locked || !repositories.length" :placeholder="repositories.length ? '选择本次使用的仓库' : '请先点击测试连接，加载仓库列表'" style="width:100%"><template #prefix><el-icon><Folder/></el-icon></template><el-option v-for="repo in repositories" :key="repo.id" :label="repo.full_name" :value="repo.full_name"/></el-select></el-form-item>
      <el-alert v-if="locked" title="当前工作区仓库已固定，如需更换请先退出登录。" type="info" :closable="false"/>
      <template v-else><p v-if="isWeb" class="dialog-description">Web 调试模式：密码仅保留在开发进程内存中，停止服务后清除。</p><el-checkbox v-else :model-value="form.remember" @update:model-value="setRemember" :disabled="loading">记住密码（使用系统加密存储）</el-checkbox></template>
    </el-form>
    <el-alert v-if="testResult" :title="testResult" type="success" :closable="false" class="mt" />
    <template #footer><el-button v-if="locked" type="primary" @click="emit('update:modelValue', false)">完成</el-button><template v-else><el-button :loading="loading" @click="run(false)">测试连接</el-button><el-button type="primary" :loading="loading" :disabled="!canSave" @click="run(true)">保存并连接</el-button></template></template>
  </el-dialog>
</template>

