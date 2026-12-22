import type { ConnectionInput, PublicConfig, Result, TaskFlowApi } from '../../shared/types'
import type { ChangeState } from '../../main/issueChanges'
import { readBaseline, readProfile, saveBaselines, savedPassword, saveProfile } from '../../web/browser-storage'
import { isZoomPercent } from '../../shared/zoom'
import { applyWebZoom } from './zoom'
import { webFocus } from './focus/webFocus'
import { issueWindowHash } from '../../shared/issueWindow'
import { dashboardExportName, dashboardImageName, dashboardJpegBytes } from '../../shared/dashboardExport'
import { formatMcpReference } from '../../shared/mcpReference'
import { attachmentFilename } from '../../shared/attachments'
import { ElMessage, ElMessageBox } from 'element-plus'

function downloadDashboard(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  try {
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

let scopes: Record<string, string> = {}
let revisions: Record<string, number> = {}
const view = crypto.getRandomValues(new Uint32Array(4)).join('-')
async function call<T>(method: string, ...args: unknown[]): Promise<Result<T>> {
  return request<T>(method, args)
}
async function request<T>(method: string, args: unknown[], sealedPassword?: string): Promise<Result<T> & { sealedPassword?: string }> {
  try {
    const key = method === 'selectRepository' ? scopes[String(args[0])] : undefined
    const baseline = key ? await readBaseline(key).catch(() => {
      ElMessage.warning('无法读取本地变更记录，请检查浏览器存储权限。')
      return undefined
    }) : undefined
    const headers = new Headers({ 'Content-Type': 'application/json', 'X-Taskflow-Client': 'web' })
    if (method === 'uploadIssueImage' || method === 'uploadIssueAttachment' || method === 'uploadCommentAttachment') headers.set('X-Taskflow-Upload', method)
    const response = await fetch('/__taskflow', { method: 'POST', headers, body: JSON.stringify({ method, args, baseline, revisions, view, sealedPassword, rememberWithoutWebCrypto: method === 'connect' && !crypto.subtle }) })
    if (response.status === 413) return { ok: false, error: { code: 'HTTP', status: 413, message: '提交内容超过服务器允许的大小。' } }
    const result = await response.json() as Result<T> & { scopes?: Record<string, string>; updates?: Record<string, ChangeState>; sealedPassword?: string }
    if (result.ok && result.scopes) { scopes = result.scopes; revisions = {} }
    if (result.ok && result.updates && Object.keys(result.updates).length) {
      // The Gitea operation already succeeded. A local storage failure must never invite a duplicate submission.
      try {
        await saveBaselines(result.updates)
        for (const [key, state] of Object.entries(result.updates)) revisions[key] = Math.max(revisions[key] || 0, state.revision)
      } catch {
        ElMessage.warning('浏览器未能保存本地变更记录，刷新后将重试。')
      }
    }
    return result
  } catch { return { ok: false, error: { code: 'NETWORK', message: '无法访问 Web 服务或浏览器存储。提交结果未知时请先刷新核对。' } } }
}
async function connectionConfig(): ReturnType<TaskFlowApi['config']> {
  const active = await call<PublicConfig>('config')
  if (!active.ok || active.data.hasPassword) return active
  const profile = await readProfile().catch(() => undefined)
  return profile ? { ok: true, data: profile.config } : active
}
async function connectionInput(input?: ConnectionInput): Promise<{ credentials?: ConnectionInput; sealedPassword?: string }> {
  if (input?.password) return { credentials: input }
  const profile = await readProfile().catch(() => undefined)
  if ((!profile?.secret && !profile?.sealedPassword) || (input && (input.username !== profile.config.username || input.baseUrl.replace(/\/+$/, '') !== profile.config.baseUrl))) return { credentials: input }
  return { credentials: { ...(input || profile.config), password: await savedPassword(profile).catch(() => '') }, sealedPassword: profile.sealedPassword }
}
async function connect(input?: ConnectionInput): ReturnType<TaskFlowApi['connect']> {
  if (!input) {
    const active = await call<PublicConfig>('config')
    if (!active.ok) return active
    if (active.data.hasPassword) return call('connect')
  }
  const { credentials, sealedPassword } = await connectionInput(input)
  if (!credentials) return { ok: false, error: { code: 'AUTH', message: '请重新登录 Gitea。' } }
  const result = await request<Extract<Awaited<ReturnType<TaskFlowApi['connect']>>, { ok: true }>['data']>('connect', [credentials], sealedPassword)
  if (result.ok) {
    try { await saveProfile(result.data.config, credentials.remember ? credentials.password : '', credentials.remember ? result.sealedPassword || sealedPassword : undefined) }
    catch {
      result.data.config.remember = false
      try {
        await saveProfile(result.data.config)
        result.data.warning = '已连接，浏览器未能加密保存密码。下次打开时请重新登录。'
      } catch { result.data.warning = '已连接，但浏览器无法保存连接配置，请检查站点存储权限。' }
    }
  } else if (result.error.code === 'REMEMBER_EXPIRED' && !input) {
    const profile = await readProfile()
    if (profile && profile.sealedPassword === sealedPassword) await saveProfile(profile.config)
  }
  return result
}
// Serialize login/profile replacement and logout across tabs of the same browser.
async function changeConnection<T>(work: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return work()
  return await navigator.locks.request('gitea-task-flow.connection', work)
}
let dirty = false
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = '' } })

const saveIssueAttachment: TaskFlowApi['saveIssueAttachment'] = async (context, number, uuid, suggestedName) => {
  let name = attachmentFilename(suggestedName)
  const browser = window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle> }
  try {
    let handle: FileSystemFileHandle | undefined
    if (browser.showSaveFilePicker) {
      // Open the picker while the click still has transient user activation.
      try { handle = await browser.showSaveFilePicker({ suggestedName: name }) }
      catch (error) {
        if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error
      }
    }
    if (!handle) {
      const answer = await ElMessageBox.prompt('文件名', '保存附件', {
        inputValue: name, inputPattern: /\S/, inputErrorMessage: '请输入文件名',
        confirmButtonText: '保存', cancelButtonText: '取消'
      })
      name = attachmentFilename(answer.value)
    }
    const response = await fetch('/__taskflow', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Taskflow-Client': 'web' },
      body: JSON.stringify({ method: 'downloadIssueAttachment', args: [context, number, uuid] })
    })
    if (!response.ok) {
      const result = await response.json()
      throw new Error(result.error?.message || '附件下载失败。')
    }
    if (!response.body || response.headers.get('Content-Type') !== 'application/octet-stream') throw new Error('未收到附件文件。')
    if (handle) {
      const destination = await handle.createWritable()
      await response.body.pipeTo(destination)
      return { ok: true, data: true }
    }
    const url = URL.createObjectURL(await response.blob())
    try {
      const link = document.createElement('a')
      link.href = url; link.download = name
      document.body.appendChild(link); link.click(); link.remove()
    } finally { setTimeout(() => URL.revokeObjectURL(url), 60_000) }
    return { ok: true, data: 'download' }
  } catch (error) {
    if (error === 'cancel' || error === 'close' || error instanceof DOMException && error.name === 'AbortError') return { ok: true, data: false }
    return { ok: false, error: { code: 'DOWNLOAD', message: (error as Error).message || '附件保存失败，请重试。' } }
  }
}

const api: TaskFlowApi = {
  saveIssueAttachment,
  async previewIssueAttachment(context, number, uuid) {
    try {
      const response = await fetch('/__taskflow', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Taskflow-Client': 'web' },
        body: JSON.stringify({ method: 'previewIssueAttachment', args: [context, number, uuid] })
      })
      if (!response.ok) return await response.json()
      const name = decodeURIComponent(response.headers.get('X-Taskflow-Filename') || '')
      return { ok: true, data: { name, bytes: await response.arrayBuffer() } }
    } catch { return { ok: false, error: { code: 'NETWORK', message: '附件读取失败，请检查连接后重试。' } } }
  },
  issuePreview: (context, number) => call('issuePreview', context, number),
  onClipboardIssue: () => () => {},
  setClipboardMonitoring: async () => ({ ok: false, error: { code: 'UNSUPPORTED', message: '剪贴板监测仅在桌面版提供。' } }),
  openIssueWindow: async (context, number) => {
    try {
      const url = new URL(window.location.href)
      url.hash = issueWindowHash(context, number)
      const popup = window.open('', '_blank', 'popup,width=960,height=800')
      if (!popup) throw new Error('独立窗口被浏览器拦截，请允许此站点打开弹窗后重试。')
      popup.opener = null
      popup.location.replace(url.href)
      return { ok: true, data: undefined }
    } catch (error) { return { ok: false, error: { code: 'WINDOW', message: (error as Error).message } } }
  },
  issueWindowMetadata: context => call('issueWindowMetadata', context),
  saveDashboardImage: async dataUrl => {
    try {
      const bytes = dashboardJpegBytes(dataUrl)
      downloadDashboard(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), dashboardImageName())
      return { ok: true, data: true }
    } catch { return { ok: false, error: { code: 'EXPORT', message: '图片下载失败，请缩小筛选范围或检查浏览器下载设置后重试。' } } }
  },
  saveDashboardMarkdown: async markdown => {
    try {
      downloadDashboard(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), dashboardExportName('md'))
      return { ok: true, data: true }
    } catch { return { ok: false, error: { code: 'EXPORT', message: 'Markdown 下载失败，请检查浏览器下载设置后重试。' } } }
  },
  setZoom: async percent => {
    if (!isZoomPercent(percent)) return { ok: false, error: { code: 'VALIDATION', message: '不支持的界面缩放比例。' } }
    applyWebZoom(percent)
    return { ok: true, data: undefined }
  },
  config: connectionConfig,
  testConnection: async input => {
    const { credentials, sealedPassword } = await connectionInput(input)
    return request('testConnection', [credentials], sealedPassword)
  },
  connect: input => changeConnection(() => connect(input)),
  logout: () => changeConnection(async () => {
    try {
      const profile = await readProfile()
      if (profile) await saveProfile(profile.config)
    } catch { return { ok: false as const, error: { code: 'STORAGE', message: '无法清除浏览器保存的登录信息，请检查站点存储权限或清除站点数据。' } } }
    const result = await call<void>('logout')
    if (result.ok) { scopes = {}; revisions = {} }
    return result
  }),
  selectRepository: (repo, state, range) => call('selectRepository', repo, state, range),
  refresh: (context, state, range, issuesOnly) => call('refresh', context, state, range, issuesOnly),
  detail: (context, number) => call('detail', context, number),
  issueSearchFields: (context, number, source) => call('issueSearchFields', context, number, source),
  closedMilestoneIssues: (context, milestone) => call('closedMilestoneIssues', context, milestone),
  ackIssueChanges: (context, number, token) => call('ackIssueChanges', context, number, token),
  issueChanges: context => call('issueChanges', context),
  resetIssueChanges: context => call('resetIssueChanges', context),
  saveIssue: (context, input, original) => call('saveIssue', context, input, original),
  setIssueState: (context, original, state) => call('setIssueState', context, original, state),
  addComment: (context, number, body) => call('addComment', context, number, body),
  editComment: (context, number, id, original, body) => call('editComment', context, number, id, original, body),
  deleteComment: (context, number, id, original) => call('deleteComment', context, number, id, original),
  uploadIssueImage: (context, number, image) => call('uploadIssueImage', context, number, image),
  uploadIssueAttachment: (context, number, file) => call('uploadIssueAttachment', context, number, file),
  uploadCommentAttachment: (context, number, id, original, file) => call('uploadCommentAttachment', context, number, id, original, file),
  deleteAttachment: (context, number, id, commentId) => call('deleteAttachment', context, number, id, commentId),
  issueImage: (context, number, uuid) => call('issueImage', context, number, uuid),
  saveGroup: (context, kind, input, original) => call('saveGroup', context, kind, input, original),
  saveLabel: (context, input, original) => call('saveLabel', context, input, original),
  setGroupState: (context, kind, original, closed) => call('setGroupState', context, kind, original, closed),
  openExternal: async value => {
    try {
      const url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL')
      window.open(url.toString(), '_blank', 'noopener,noreferrer'); return { ok: true, data: undefined }
    } catch { return { ok: false, error: { code: 'VALIDATION', message: '仅允许打开 HTTP/HTTPS 链接。' } } }
  },
  copyIssueLink: copyText,
  copyMcpReference: reference => copyText(formatMcpReference(reference)),
  setDirty: value => { dirty = value }
}

async function copyText(value: string): Promise<Result<void>> {
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(value)
    else {
      // Plain HTTP exposes synchronous copy during a user gesture.
      let copied = false
      const onCopy = (event: ClipboardEvent) => {
        if (!event.clipboardData) return
        event.clipboardData.setData('text/plain', value)
        event.preventDefault()
        copied = true
      }
      document.addEventListener('copy', onCopy)
      try {
        if (!document.execCommand('copy') || !copied) throw new Error('Clipboard unavailable')
      } finally { document.removeEventListener('copy', onCopy) }
    }
    return { ok: true, data: undefined }
  } catch { return { ok: false, error: { code: 'CLIPBOARD', message: '复制失败，请检查剪贴板权限后重试。' } } }
}
window.taskflow = api
window.focusTimer = webFocus()
