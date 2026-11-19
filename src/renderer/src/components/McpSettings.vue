<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { McpStatus } from '../../../shared/types'
import { unwrap } from '../store'

const api = window.taskflow.mcp!
const status = ref<McpStatus>(), secret = ref(''), busy = ref(false), error = ref('')
async function act(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await action(); status.value = unwrap(await api.status()) }
  catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
onMounted(() => act(async () => {}))
function listen(address?: string) { return act(async () => { status.value = unwrap(await api.listen(address)) }) }
function issue() { return act(async () => { secret.value = ''; secret.value = unwrap(await api.issueKey()) }) }
function revoke() { return act(async () => { secret.value = ''; unwrap(await api.revoke()) }) }
function copy(format: 'codex' | 'json') {
  return act(async () => {
    unwrap(await api.copyConfig(format))
    ElMessage.success(format === 'codex' ? 'Codex TOML 配置已复制' : '通用 JSON 配置已复制')
  })
}
</script>

<template>
  <details class="mcp-settings">
    <summary>MCP 服务</summary>
    <template v-if="status">
      <p role="status">{{ status.error || (status.endpoint ? '正在监听' : '等待网络') }}</p>
      <label>监听网卡
        <select :value="status.address" :disabled="busy" @change="listen(($event.target as HTMLSelectElement).value)">
          <option v-for="item in status.interfaces" :key="item.address" :value="item.address">{{ item.name }} · {{ item.address }}</option>
        </select>
      </label>
      <el-button size="small" :disabled="busy" @click="listen()">重试监听</el-button>
      <p v-if="status.endpoint"><code>{{ status.endpoint }}</code></p>
      <p v-if="status.login">{{ status.login }} · {{ status.repos.join('、') }}</p>
      <p v-else>登录并勾选仓库后可生成个人密钥。</p>
      <div v-if="status.login" class="mcp-actions">
        <el-button size="small" :disabled="busy" @click="issue">{{ status.hasKey ? '重置个人密钥' : '生成个人密钥' }}</el-button>
        <el-button v-if="status.hasKey" size="small" :disabled="busy" @click="revoke">撤销密钥</el-button>
        <el-button size="small" :disabled="busy || !status.endpoint || !status.hasKey" @click="copy('codex')">复制 Codex 配置</el-button>
        <el-button size="small" :disabled="busy || !status.endpoint || !status.hasKey" @click="copy('json')">复制通用 JSON</el-button>
      </div>
      <label v-if="secret">个人密钥（仅本次显示）
        <input :value="secret" readonly aria-label="新生成的 MCP 密钥" @focus="($event.target as HTMLInputElement).select()">
      </label>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </details>
</template>

<style scoped>
.mcp-settings { margin: 12px 0; padding: 10px 0; border-top: 1px solid var(--tf-divider); color: var(--tf-secondary); overflow-wrap: anywhere; }
summary { cursor: pointer; font-weight: 600; }
label { display: block; margin: 8px 0; }
select, input { display: block; width: 100%; margin: 4px 0; color: inherit; background: var(--tf-surface); border: 1px solid var(--tf-divider); padding: 5px; }
.mcp-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.mcp-actions .el-button { margin: 0; }
</style>
