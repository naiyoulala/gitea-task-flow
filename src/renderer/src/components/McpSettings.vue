<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowRight } from '@element-plus/icons-vue'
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
function listen(address?: string, port?: number) { return act(async () => { status.value = unwrap(await api.listen(address, port)) }) }
function changePort(port?: number) {
  if (port !== undefined && status.value && port !== status.value.port) return listen(status.value.address, port)
}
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
    <summary>
      <strong>MCP 服务</strong>
      <span v-if="status" class="listener-status" role="status">
        <i :class="{ listening: status.endpoint }"/>{{ status.endpoint ? '正在监听' : status.error ? '监听失败' : '等待网络' }}
      </span>
      <el-icon class="chevron"><ArrowRight/></el-icon>
    </summary>
    <div v-if="status" class="mcp-body">
      <label for="mcp-interface">监听网卡</label>
      <el-select id="mcp-interface" :model-value="status.address" :disabled="busy" aria-label="监听网卡" @change="listen">
        <el-option v-for="item in status.interfaces" :key="item.address" :value="item.address" :label="item.name + ' · ' + item.address"/>
      </el-select>
      <label for="mcp-port">监听端口</label>
      <el-input-number id="mcp-port" :model-value="status.port" :min="1" :max="65535" :precision="0" :controls="false" :disabled="busy"
        aria-label="监听端口" :value-on-clear="status.port" @change="changePort"/>
      <span>连接地址</span>
      <div class="endpoint"><code>{{ status.endpoint || '—' }}</code><el-button link type="primary" :disabled="busy" @click="listen()">重试监听</el-button></div>
      <p v-if="status.error" class="error" role="alert">{{ status.error }}</p>
      <template v-if="status.login"><span>授权范围</span><div class="scope">{{ status.login }} · {{ status.repos.join('、') }}</div></template>
      <p v-else>登录并勾选仓库后可生成个人密钥。</p>
      <template v-if="status.login">
        <span>个人密钥</span>
        <div class="mcp-actions">
          <el-button size="small" :disabled="busy" @click="issue">{{ status.hasKey ? '重置个人密钥' : '生成个人密钥' }}</el-button>
          <el-button v-if="status.hasKey" size="small" :disabled="busy" @click="revoke">撤销密钥</el-button>
        </div>
        <span>客户端配置</span>
        <div class="mcp-actions">
          <el-button size="small" :disabled="busy || !status.endpoint || !status.hasKey" @click="copy('codex')">复制 Codex 配置</el-button>
          <el-button size="small" :disabled="busy || !status.endpoint || !status.hasKey" @click="copy('json')">复制通用 JSON</el-button>
        </div>
      </template>
      <template v-if="secret"><label for="mcp-secret">新密钥</label>
        <el-input id="mcp-secret" :model-value="secret" readonly show-password type="password" aria-label="新生成的 MCP 密钥" @focus="($event.target as HTMLInputElement).select()"/>
      </template>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </details>
</template>

<style scoped>
.mcp-settings { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--tf-divider); color: var(--tf-text); }
summary { display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 14px; }
summary::-webkit-details-marker { display: none; }
.listener-status { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tf-secondary); }
.listener-status i { width: 7px; height: 7px; border-radius: 50%; background: var(--tf-muted); }
.listener-status i.listening { background: var(--el-color-success); }
.chevron { color: var(--tf-muted); }
details[open] .chevron { transform: rotate(90deg); }
.mcp-body { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 12px; align-items: center; margin-top: 14px; font-size: 13px; }
.endpoint, .mcp-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.endpoint code, .scope { font-size: 12px; color: var(--tf-secondary); overflow-wrap: anywhere; }
.mcp-body p { grid-column: 1 / -1; margin: 0; color: var(--tf-muted); }
.mcp-settings .error { color: var(--el-color-danger); }
.mcp-actions .el-button { margin: 0; }
</style>
