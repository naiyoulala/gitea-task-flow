import type { Result, TaskFlowApi } from '../../shared/types'
import { isZoomPercent } from '../../shared/zoom'
import { applyWebZoom } from './zoom'
import { issueWindowHash } from '../../shared/issueWindow'
import { dashboardImageName, dashboardJpegBytes } from '../../shared/dashboardExport'

async function call<T>(method: string, ...args: unknown[]): Promise<Result<T>> {
  try {
    const response = await fetch('/__taskflow', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Taskflow-Client': 'web-dev' }, body: JSON.stringify({ method, args }) })
    return await response.json() as Result<T>
  } catch { return { ok: false, error: { code: 'NETWORK', message: '开发 API 服务不可用，请确认 npm run dev-web 仍在运行。提交结果未知时请先刷新核对。' } } }
}
let dirty = false
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = '' } })
const api: TaskFlowApi = {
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
    let url: string | undefined
    try {
      const bytes = dashboardJpegBytes(dataUrl)
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
      const link = document.createElement('a')
      link.href = url; link.download = dashboardImageName()
      document.body.appendChild(link); link.click(); link.remove()
      return { ok: true, data: true }
    } catch { return { ok: false, error: { code: 'EXPORT', message: '图片下载失败，请缩小筛选范围或检查浏览器下载设置后重试。' } } }
    finally { if (url) { const downloadUrl = url; setTimeout(() => URL.revokeObjectURL(downloadUrl), 60_000) } }
  },
  setZoom: async percent => {
    if (!isZoomPercent(percent)) return { ok: false, error: { code: 'VALIDATION', message: '不支持的界面缩放比例。' } }
    applyWebZoom(percent)
    return { ok: true, data: undefined }
  },
  config: () => call('config'),
  testConnection: input => call('testConnection', input),
  connect: input => call('connect', input),
  logout: () => call('logout'),
  selectRepository: (repo, state, range) => call('selectRepository', repo, state, range),
  refresh: (context, state, range, issuesOnly) => call('refresh', context, state, range, issuesOnly),
  detail: (context, number) => call('detail', context, number),
  ackIssueChanges: (context, number, token) => call('ackIssueChanges', context, number, token),
  issueChanges: context => call('issueChanges', context),
  resetIssueChanges: context => call('resetIssueChanges', context),
  saveIssue: (context, input, original) => call('saveIssue', context, input, original),
  setIssueState: (context, original, state) => call('setIssueState', context, original, state),
  addComment: (context, number, body) => call('addComment', context, number, body),
  uploadIssueImage: (context, number, image) => call('uploadIssueImage', context, number, image),
  uploadIssueAttachment: (context, number, file) => call('uploadIssueAttachment', context, number, file),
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
  copyIssueLink: async value => {
    try {
      await navigator.clipboard.writeText(value)
      return { ok: true, data: undefined }
    } catch { return { ok: false, error: { code: 'CLIPBOARD', message: '复制失败，请检查剪贴板权限后重试。' } } }
  },
  setDirty: value => { dirty = value }
}
window.taskflow = api
