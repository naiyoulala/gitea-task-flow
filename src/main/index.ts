import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ApiError } from './api'
import { createOperations } from './operations'
import { ConfigStore } from './config'
import { FileChangeStorage } from './issueChanges'
import { installCopyMenu } from './contextMenu'
import type { Context, Result } from '../shared/types'
import { issueWindowHash, type IssueWindowTarget } from '../shared/issueWindow'
import { isZoomPercent } from '../shared/zoom'
import { saveDashboardImage } from './dashboardExport'
import { attachmentFilename, saveAttachmentFile } from './attachmentDownload'
import icon from '../renderer/public/icon.png?asset'

// Resolve the existing profile before changing Electron's display name.
const profilePath = process.env.TASKFLOW_USER_DATA || app.getPath('userData')
app.setName('Gitea工作管理')
app.setPath('userData', profilePath)
let window: BrowserWindow | null = null
const windows = new Map<BrowserWindow, { dirty: boolean; target?: IssueWindowTarget }>()
const config = new ConfigStore()
const backend = createOperations(config, url => shell.openExternal(url), new FileChangeStorage(join(profilePath, 'issue-changes')))
const operations = {
  ...backend.methods,
  openIssueWindow: async (context: Context, number: number) => {
    backend.checkContext(context)
    await createWindow({ context, number })
  },
  copyIssueLink: async (value: string): Promise<void> => {
    let url: URL
    try { url = new URL(value) } catch { throw new ApiError('VALIDATION', '工作内容链接无效。') }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ApiError('VALIDATION', '仅支持复制 HTTP/HTTPS 工作内容链接。')
    try { await clipboard.writeText(url.toString()) }
    catch { throw new ApiError('CLIPBOARD', '复制失败，请稍后重试。') }
  }
}
const rendererFile = join(__dirname, '../renderer/index.html')
const devUrl = process.env.ELECTRON_RENDERER_URL
function senderWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | undefined {
  const sender = BrowserWindow.fromWebContents(event.sender)
  if (!sender || !windows.has(sender) || event.senderFrame !== sender.webContents.mainFrame) return
  const url = event.senderFrame.url.split('#')[0]
  if (devUrl ? url.startsWith(`${new URL(devUrl).origin}/`) : url === pathToFileURL(rendererFile).href) return sender
}
async function createWindow(target?: IssueWindowTarget): Promise<void> {
  const hash = target ? issueWindowHash(target.context, target.number) : ''
  const view = new BrowserWindow({ width: target ? 960 : 1460, height: target ? 800 : 950, minWidth: 500, minHeight: 300, show: false,
    title: 'Gitea工作管理', backgroundColor: '#f4f7fb', icon,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  if (!target) window = view
  const state = { dirty: false, target }
  windows.set(view, state)
  view.on('closed', () => { windows.delete(view); if (window === view) window = null })
  view.setMenuBarVisibility(false)
  installCopyMenu(view)
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.webContents.on('will-navigate', event => event.preventDefault())
  view.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  view.on('close', event => {
    if (state.dirty && dialog.showMessageBoxSync(view, { type: 'question', title: '存在未保存内容', message: '还有未保存的修改或评论，确定放弃并退出？', buttons: ['继续编辑', '放弃并退出'], defaultId: 0, cancelId: 0 }) !== 1) event.preventDefault()
  })
  view.once('ready-to-show', () => { if (!process.env.TASKFLOW_TEST_HIDE) view.show() })
  try {
    if (devUrl) { const url = new URL(devUrl); url.hash = hash; await view.loadURL(url.href) }
    else await view.loadFile(rendererFile, { hash })
  } catch (error) { if (!view.isDestroyed()) view.destroy(); throw error }
}

function allowedInIssueWindow(target: IssueWindowTarget, name: string, args: unknown[]): boolean {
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
    case 'saveIssueAttachment':
      return args[1] === target.number
    case 'saveIssue':
      return (args[2] as { number?: number } | undefined)?.number === target.number
    case 'setIssueState':
      return (args[1] as { number?: number } | undefined)?.number === target.number
    default:
      return false
  }
}
void app.whenReady().then(async () => {
  await config.load()
  const windowOperations = {
    setZoom: (sender: BrowserWindow, percent: number) => {
      if (!isZoomPercent(percent)) throw new ApiError('VALIDATION', '不支持的界面缩放比例。')
      sender.webContents.setZoomFactor(percent / 100)
    },
    saveDashboardImage,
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
  await createWindow()
  app.on('activate', () => { if (!window) void createWindow() })
})
app.on('window-all-closed', () => { backend.dispose(); if (process.platform !== 'darwin') app.quit() })
