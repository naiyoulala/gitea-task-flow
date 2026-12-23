<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Connection, Folder, Lock, SwitchButton, User as UserIcon } from '@element-plus/icons-vue'
import type { Repository } from '../../../shared/types'
import { appInfo } from '../../../shared/appInfo'
import { useZoom } from '../zoom'
import { motionPreference, setMotion } from '../motion'
import { useWorkspace, unwrap, plain } from '../store'
import McpSettings from './McpSettings.vue'
import FocusSwitch from '../focus/FocusSwitch.vue'
const about = ref(appInfo)
const { percent: zoomPercent, changing: zoomChanging, zoomOptions, setZoom } = useZoom()
async function changeZoom(value: number): Promise<void> {
  try { await setZoom(value) } catch (error) { ElMessage.error((error as Error).message) }
}
const props = defineProps<{ modelValue: boolean; logoutDisabled: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; connected: []; dirty: [boolean]; logout: [] }>()
const store = useWorkspace()
const loading = ref(false), testResult = ref('')
const clearingChanges = ref(false)
const savingClipboard = ref(false)
const savingFocus = ref(false)
const clipboardMonitoring = computed(() => store.config?.clipboardMonitoring !== false)
const settingsBusy = computed(() => clearingChanges.value || savingClipboard.value || savingFocus.value)
async function changeClipboardMonitoring(value: boolean | string | number): Promise<void> {
  if (typeof value !== 'boolean' || savingClipboard.value) return
  savingClipboard.value = true
  try {
    unwrap(await window.taskflow.setClipboardMonitoring(value))
    if (store.config) store.config.clipboardMonitoring = value
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { savingClipboard.value = false }
}
const canClearChanges = computed(() => !!store.context && (!store.busy || clearingChanges.value))
async function clearChanges(): Promise<void> {
  if (clearingChanges.value || store.busy) return
  clearingChanges.value = true
  try {
    await store.resetIssueChanges()
    if (store.changeWarning) ElMessage.warning(store.changeWarning)
    else ElMessage.success('已同步最新未关闭清单，并清理全部变更标识。')
  } catch (error) { ElMessage.error(`清理未完成：${(error as Error).message}`) }
  finally { clearingChanges.value = false }
}
const form = ref({ baseUrl: '', username: '', password: '', remember: false, repository: '', selectedRepositories: [] as string[] })
const isWeb = ref(__WEB_APP__), repositories = ref<Repository[]>([])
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
  if (loading.value || settingsBusy.value) return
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
  <el-dialog :model-value="modelValue" title="连接 Gitea" :width="locked ? '920px' : '510px'" align-center :before-close="close" :close-on-click-modal="false" :close-on-press-escape="!loading && !settingsBusy" :show-close="!loading && !settingsBusy" @update:model-value="emit('update:modelValue', $event)">
    <template #header="{ titleId, titleClass }">
      <div v-if="locked" class="settings-columns settings-heading"><span :id="titleId" :class="titleClass">连接 Gitea</span><span :class="titleClass">设置</span></div>
      <span v-else :id="titleId" :class="titleClass">连接 Gitea</span>
    </template>
    <div :class="{ 'settings-columns': locked, 'settings-content': locked }">
      <section class="connection-panel" aria-label="Gitea 连接信息">
        <p class="dialog-description">验证登录账号，选择本次工作使用的仓库。</p>
        <el-form label-position="top" :class="{ 'locked-connection': locked }" @submit.prevent="run(true)">
          <el-form-item label="服务地址"><el-input :model-value="form.baseUrl" @update:model-value="setBaseUrl" :prefix-icon="Connection" placeholder="http://gitea.example.com" :disabled="loading || locked" /></el-form-item>
          <el-form-item label="登录账号"><el-input :model-value="form.username" @update:model-value="setUsername" :prefix-icon="UserIcon" autocomplete="username" :disabled="loading || locked" /></el-form-item>
          <el-form-item v-if="!locked" label="密码"><el-input :model-value="form.password" @update:model-value="setPassword" :prefix-icon="Lock" type="password" show-password autocomplete="current-password" :placeholder="passwordHint" :disabled="loading" /></el-form-item>
          <el-form-item label="Git 仓库" required><el-select :model-value="form.selectedRepositories" @update:model-value="setRepository" multiple :reserve-keyword="false" filterable :disabled="loading || locked || !repositories.length" :placeholder="repositories.length ? '选择本次使用的仓库' : '请先点击测试连接，加载仓库列表'" style="width:100%"><template #prefix><el-icon><Folder/></el-icon></template><el-option v-for="repo in repositories" :key="repo.id" :label="repo.full_name" :value="repo.full_name"/></el-select></el-form-item>
          <el-alert v-if="locked" title="当前工作区仓库已固定，如需更换请先退出登录。" type="info" :closable="false"/>
          <el-checkbox v-else :model-value="form.remember" @update:model-value="setRemember" :disabled="loading">记住密码（{{ isWeb ? '仅在此浏览器保存' : '使用系统加密存储' }}）</el-checkbox>
        </el-form>
        <el-button v-if="locked" class="mt" type="danger" plain :icon="SwitchButton" :disabled="logoutDisabled || settingsBusy" @click="emit('logout')">退出登录</el-button>
        <el-alert v-if="testResult" :title="testResult" type="success" :closable="false" class="mt" />
        <FocusSwitch v-if="modelValue && !locked" v-model:saving="savingFocus" class="mt"/>
        <McpSettings v-if="modelValue && !isWeb && !locked"/>
      </section>
      <aside v-if="locked" class="settings-sidebar">
        <section class="display-settings" aria-label="显示设置">
          <label for="app-zoom">界面缩放</label>
          <el-select id="app-zoom" :model-value="zoomPercent" :disabled="zoomChanging" aria-label="界面缩放" @update:model-value="changeZoom">
            <el-option v-for="value in zoomOptions" :key="value" :value="value" :label="`${value}%${value === 100 ? '（默认）' : ''}`"/>
          </el-select>
          <label for="app-motion">动画效果</label>
          <el-select id="app-motion" :model-value="motionPreference" aria-label="动画效果" @update:model-value="setMotion">
            <el-option label="打开" value="on"/>
            <el-option label="关闭" value="off"/>
            <el-option label="跟随系统" value="system"/>
          </el-select>
          <p>立即生效，自动保存，下次启动时恢复。</p>
          <hr class="settings-divider"/>
          <FocusSwitch v-if="modelValue" v-model:saving="savingFocus"/>
          <template v-if="!isWeb">
            <hr class="settings-divider"/>
            <label for="clipboard-monitoring">剪贴板监测</label>
            <el-switch id="clipboard-monitoring" aria-label="剪贴板监测" :model-value="clipboardMonitoring" :loading="savingClipboard" @update:model-value="changeClipboardMonitoring"/>
            <p>复制已选仓库的工作内容链接时，在主窗口标签页打开。</p>
          </template>
          <hr class="settings-divider"/>
          <span>变更标识</span>
          <el-button :loading="clearingChanges" :disabled="!canClearChanges" @click="clearChanges">一键清理变更标识</el-button>
          <p>同步当前工作区所有仓库的最新未关闭清单，并清除全部变更标识；之后的新变化仍会提示。</p>
        </section>
        <McpSettings v-if="modelValue && !isWeb"/>
        <section class="about-section" aria-label="关于 Gitea工作管理">
          <h3>关于</h3>
          <div class="about-brand"><img src="/icon.svg" alt=""/><strong>{{ about.name }}</strong></div>
          <dl class="about-metadata"><dt>版本号</dt><dd>{{ about.version }}</dd><dt>作者</dt><dd>{{ about.author }}</dd></dl>
          <p class="about-description">{{ about.description }}。按仓库、项目和里程碑组织工作内容，支持多人协作、评论与附件管理。</p>
        </section>
      </aside>
    </div>
    <template #footer><el-button v-if="locked" type="primary" :disabled="settingsBusy" @click="emit('update:modelValue', false)">完成</el-button><template v-else><el-button :loading="loading" @click="run(false)">测试连接</el-button><el-button type="primary" :loading="loading" :disabled="!canSave" @click="run(true)">保存并连接</el-button></template></template>
  </el-dialog>
</template>
<style scoped>
.settings-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}
.settings-heading{padding-right:2px}
.settings-heading>span:last-child{padding-left:24px}
.settings-content{max-height:calc(var(--app-viewport-height,100vh) - 170px);overflow-y:auto;padding-right:2px}
.settings-sidebar{min-width:0;padding-left:24px;border-left:1px solid var(--tf-divider)}
.connection-panel{min-width:0}
.display-settings{display:grid;grid-template-columns:minmax(0,1fr) 160px;align-items:center;gap:8px}
.display-settings .focus-switch{grid-column:1 / -1;grid-template-columns:subgrid}
.display-settings label{font-size:13px;color:var(--tf-text)}
.display-settings p{grid-column:1 / -1;margin:0;font-size:12px;color:var(--tf-muted)}
.settings-divider{grid-column:1 / -1;width:100%;margin:4px 0;border:0;border-top:1px solid var(--tf-divider)}
.about-section{margin-top:16px;padding-top:14px;border-top:1px solid var(--tf-divider)}
.about-section h3{margin:0 0 12px;font-size:14px;color:var(--tf-text)}
.about-brand{display:flex;align-items:center;gap:10px;color:var(--tf-text)}
.about-brand img{width:28px;height:28px}
.about-metadata{display:grid;grid-template-columns:64px 1fr;gap:6px 12px;margin:12px 0;font-size:12px}
.about-metadata dt{color:var(--tf-muted)}
.about-metadata dd{margin:0;color:var(--tf-text);overflow-wrap:anywhere}
.about-description{margin:0;color:var(--tf-secondary);font-size:12px;line-height:1.8}
@media(max-width:760px){
  .settings-columns{grid-template-columns:minmax(0,1fr);gap:20px}
  .settings-heading{display:block}
  .settings-heading>span:last-child{display:none}
  .settings-sidebar{padding-left:0;padding-top:20px;border-left:0;border-top:1px solid var(--tf-divider)}
}
</style>

