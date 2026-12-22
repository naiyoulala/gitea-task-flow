import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ApiError } from './api'
import { createOperations } from './operations'
import { ConfigStore } from './config'
import { FileChangeStorage } from './issueChanges'
import { DesktopMcp } from './mcp/server'
import { clientConfig } from './mcp/clientConfig'
import { formatMcpReference, type McpReference } from '../shared/mcpReference'
import { dashboardRenderer } from './mcp/dashboard'
import { installCopyMenu } from './contextMenu'
import { watchIssueClipboard } from './issueClipboard'
import type { ConnectionInput, Context, Result } from '../shared/types'
import { issueWindowHash, type IssueWindowTarget } from '../shared/issueWindow'
import { isZoomPercent } from '../shared/zoom'
import { saveDashboardImage, saveDashboardMarkdown } from './dashboardExport'
import { attachmentFilename, saveAttachmentFile } from './attachmentDownload'
import { DesktopFocus } from './focus/desktop'
import icon from '../renderer/public/icon.png?asset'

// Resolve the existing profile before changing Electron's display name.
const profilePath = process.env.TASKFLOW_USER_DATA || app.getPath('userData')
app.setName('Gitea工作管理')
app.setPath('userData', profilePath)
if (process.platform === 'win32') {
  // Windows groups taskbar buttons by AppUserModelID. Keep electron.exe away from the NSIS shortcut.
  const appId = 'local.gitea.taskflow'
  app.setAppUserModelId(app.isPackaged ? appId : appId + '.dev')
}
let window: BrowserWindow | null = null
let focus: DesktopFocus | undefined
let quitting = false
const windows = new Map<BrowserWindow, { dirty: boolean; target?: IssueWindowTarget }>()
const config = new ConfigStore()
const backend = createOperations(config, url => shell.openExternal(url), new FileChangeStorage(join(profilePath, 'issue-changes')))
let clipboardWatch: ReturnType<typeof watchIssueClipboard> | undefined
const pendingClipboardIssues: IssueWindowTarget[] = []
const rendererFile = join(__dirname, '../renderer/index.html')
const devUrl = process.env.ELECTRON_RENDERER_URL
const mcp = new DesktopMcp(profilePath, backend, notice => {
  for (const [view, { target }] of windows) {
    if (target && (target.context.generation !== notice.generation || !notice.repos.includes(target.context.repo) || (notice.number && target.number !== notice.number))) continue
    if (!view.isDestroyed()) view.webContents.send('taskflow:mcpChange', notice)
  }
}, dashboardRenderer(join(__dirname, '../preload/index.js'), rendererFile, devUrl), {
  async encrypt(secret) {
    if (!await safeStorage.isAsyncEncryptionAvailable()) return
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return
    return (await safeStorage.encryptStringAsync(secret)).toString('base64')
  },
  async decrypt(ciphertext) { return (await safeStorage.decryptStringAsync(Buffer.from(ciphertext, 'base64'))).result }
})
function syncClipboardWatch(): void {
  const session = backend.identity()
  if (!config.clipboardMonitoring || !session) {
    clipboardWatch?.stop()
    clipboardWatch = undefined
    pendingClipboardIssues.length = 0
  } else if (!clipboardWatch) {
    clipboardWatch = watchIssueClipboard(session, clipboard, revealClipboardIssue)
  }
}
const operations = {
  ...backend.methods,
  connect: async (input?: ConnectionInput) => {
    const result = await backend.methods.connect(input)
    syncClipboardWatch()
    return result
  },
  setClipboardMonitoring: async (enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new ApiError('VALIDATION', '剪贴板监测开关值无效。')
    await config.setClipboardMonitoring(enabled)
    syncClipboardWatch()
  },
  mcpStatus: () => mcp.status(),
  mcpListen: (address?: string, port?: number) => mcp.listen(address, port),
  mcpIssueKey: () => mcp.access.issue(),
  mcpRevoke: () => mcp.access.revoke(),
  mcpCopyConfig: async (format: 'codex' | 'json') => {
    if (format !== 'codex' && format !== 'json') throw new ApiError('VALIDATION', '配置格式无效。')
    const secret = await mcp.access.keyForConfig()
    const { endpoint } = mcp.status()
    if (!endpoint || !mcp.access.authenticate('Bearer ' + secret)) throw new ApiError('VALIDATION', '连接地址或密钥已失效。')
    await clipboard.writeText(clientConfig(format, endpoint, secret))
  },
  logout: async () => {
    const pending = backend.pendingRemoteWrite
    if (pending) {
      // Stop the caller before waiting for it to leave the shared write guard.
      await mcp.access.revoke()
      await pending
    }
    const loggedOut = backend.methods.logout()
    const disconnected = !backend.identity()
    if (disconnected) syncClipboardWatch()
    await Promise.all([loggedOut, disconnected && mcp.access.revoke()])
  },
  openIssueWindow: async (context: Context, number: number) => {
    backend.checkContext(context)
    await createWindow({ context, number })
  },
  copyIssueLink: async (value: string): Promise<void> => {
    let url: URL
    try { url = new URL(value) } catch { throw new ApiError('VALIDATION', '工作内容链接无效。') }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ApiError('VALIDATION', '仅支持复制 HTTP/HTTPS 工作内容链接。')
    try {
      if (clipboardWatch) await clipboardWatch.copyLink(url.href)
      else await clipboard.writeText(url.href)
    }
    catch { throw new ApiError('CLIPBOARD', '复制失败，请稍后重试。') }
  },
  copyMcpReference: async (reference: McpReference): Promise<void> => {
    try { await clipboard.writeText(formatMcpReference(reference)) }
    catch { throw new ApiError('CLIPBOARD', '复制 MCP 信息失败，请稍后重试。') }
  }
}
function trustedFrame(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false
  const url = event.senderFrame.url.split('#')[0]
  return devUrl ? url.startsWith(`${new URL(devUrl).origin}/`) : url === pathToFileURL(rendererFile).href
}
function senderWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | undefined {
  const sender = BrowserWindow.fromWebContents(event.sender)
  if (sender && windows.has(sender) && trustedFrame(event)) return sender
}
function discardChanges(view: BrowserWindow): boolean {
  if (view.isMinimized()) view.restore()
  if (!view.isVisible()) view.show()
  return dialog.showMessageBoxSync(view, { type: 'question', title: '存在未保存内容', message: '还有未保存的修改或评论，确定放弃并退出？', buttons: ['继续编辑', '放弃并退出'], defaultId: 0, cancelId: 0 }) === 1
}
function showMain(): void {
  if (!window) { void createWindow(); return }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}
async function createWindow(target?: IssueWindowTarget): Promise<BrowserWindow> {
  const hash = target ? issueWindowHash(target.context, target.number) : ''
  const view = new BrowserWindow({ width: target ? 960 : 1460, height: target ? 800 : 950, minWidth: 500, minHeight: 300, show: false,
    title: 'Gitea工作管理', backgroundColor: '#f4f7fb', icon,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      additionalArguments: target ? [] : ['--taskflow-focus=workspace'] }
  })
  if (!target) window = view
  const state = { dirty: false, target }
  windows.set(view, state)
  view.on('closed', () => {
    windows.delete(view)
    if (window === view) {
      window = null
      focus?.closeWindows()
    }
  })
  view.setMenuBarVisibility(false)
  installCopyMenu(view)
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.webContents.on('will-navigate', event => event.preventDefault())
  view.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  view.on('close', event => {
    if (!quitting && state.dirty && !discardChanges(view)) event.preventDefault()
  })
  view.once('ready-to-show', () => { if (!process.env.TASKFLOW_TEST_HIDE) view.show() })
  try {
    if (devUrl) { const url = new URL(devUrl); url.hash = hash; await view.loadURL(url.href) }
    else await view.loadFile(rendererFile, { hash })
  } catch (error) { if (!view.isDestroyed()) view.destroy(); throw error }
  return view
}

async function revealClipboardIssue(target: IssueWindowTarget): Promise<void> {
  backend.checkContext(target.context)
  const watch = clipboardWatch
  const view = window ?? await createWindow()
  backend.checkContext(target.context)
  if (watch !== clipboardWatch || view.isDestroyed()) return
  pendingClipboardIssues.push(target)
  if (view.isMinimized()) view.restore()
  view.show()
  view.focus()
  view.webContents.send('taskflow:clipboardIssuesAvailable')
}

function allowedInIssueWindow(target: IssueWindowTarget, name: string, args: unknown[]): boolean {
  if (name === 'copyMcpReference') {
    const reference = args[0] as McpReference | undefined
    return reference?.repo === target.context.repo && reference.issue?.number === target.number
  }
  if (['config', 'setZoom', 'copyIssueLink', 'openExternal'].includes(name)) return true
  const context = args[0] as Context | undefined
  if (context?.generation !== target.context.generation) return false
  if (name === 'issuePreview' || name === 'issueImage' || name === 'openIssueWindow') return true
  if (context.repo !== target.context.repo) return false
  switch (name) {
    case 'issueWindowMetadata':
    case 'issueChanges':
      return true
    case 'detail':
    case 'editComment':
    case 'deleteComment':
    case 'addComment':
    case 'uploadIssueAttachment':
    case 'uploadCommentAttachment':
    case 'deleteAttachment':
    case 'saveIssueAttachment':
    case 'previewIssueAttachment':
      return args[1] === target.number
    case 'saveIssue':
      return (args[2] as { number?: number } | undefined)?.number === target.number
    case 'setIssueState':
      return (args[1] as { number?: number } | undefined)?.number === target.number
    default:
      return false
  }
}
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(async () => {
  await config.load()
  await mcp.start()
  ipcMain.handle('taskflow:takeClipboardIssues', event => {
    const sender = senderWindow(event)
    return sender && sender === window ? pendingClipboardIssues.splice(0) : []
  })
  const windowOperations = {
    setZoom: (sender: BrowserWindow, percent: number) => {
      if (!isZoomPercent(percent)) throw new ApiError('VALIDATION', '不支持的界面缩放比例。')
      sender.webContents.setZoomFactor(percent / 100)
    },
    saveDashboardImage,
    saveDashboardMarkdown,
    saveIssueAttachment: async (sender: BrowserWindow, context: Context, number: number, uuid: string) => {
      const attachment = await backend.prepareIssueAttachment(context, number, uuid)
      const { canceled, filePath } = await dialog.showSaveDialog(sender, {
        title: '保存附件', defaultPath: attachmentFilename(attachment.name)
      })
      if (canceled || !filePath) return false
      await saveAttachmentFile(filePath, attachment.download)
      return true
    }
  }
  for (const name of [...Object.keys(operations), ...Object.keys(windowOperations)]) {
    ipcMain.handle(`taskflow:${name}`, async (event, ...args): Promise<Result<unknown>> => {
      const sender = senderWindow(event)
      const target = sender && windows.get(sender)?.target
      if (!sender || (target && !allowedInIssueWindow(target, name, args))) return { ok: false, error: { code: 'FORBIDDEN', message: '调用来源无效。' } }
      try {
        if (Object.hasOwn(windowOperations, name)) {
          const handler = windowOperations[name as keyof typeof windowOperations] as (sender: BrowserWindow, ...args: unknown[]) => unknown
          return { ok: true, data: await handler(sender, ...args) }
        }
        const handler = operations[name as keyof typeof operations] as (...args: unknown[]) => unknown
        return { ok: true, data: await handler(...args) }
      }
      catch (error) { return { ok: false, error: error instanceof ApiError ? { code: error.code, message: error.message, status: error.status } : { code: 'INTERNAL', message: '操作未完成，请检查配置或重新尝试。' } } }
    })
  }
  ipcMain.on('taskflow:dirty', (event, value) => {
    const sender = senderWindow(event)
    if (sender) windows.get(sender)!.dirty = value === true
  })
  focus = new DesktopFocus({
    icon, profile: profilePath, preload: join(__dirname, '../preload/index.js'),
    main: () => window, trusted: trustedFrame,
    load: view => devUrl ? view.loadURL(devUrl) : view.loadFile(rendererFile)
  })
  focus.start()
  await createWindow()
  app.on('activate', showMain)
  app.on('second-instance', showMain)
})
app.on('before-quit', event => {
  for (const [view, state] of windows) {
    if (state.dirty && !discardChanges(view)) {
      event.preventDefault()
      return
    }
  }
  quitting = true
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => { focus?.dispose(); clipboardWatch?.stop(); mcp.close(); backend.dispose() })
