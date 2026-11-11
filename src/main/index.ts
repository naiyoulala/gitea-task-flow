import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ApiError } from './api'
import { createOperations } from './operations'
import { ConfigStore } from './config'
import type { Result } from '../shared/types'
import icon from '../renderer/public/icon.png?asset'

if (process.env.TASKFLOW_USER_DATA) app.setPath('userData', process.env.TASKFLOW_USER_DATA)
let window: BrowserWindow | null = null
let dirty = false
const config = new ConfigStore()
const backend = createOperations(config, url => shell.openExternal(url))
const operations = backend.methods
const rendererFile = join(__dirname, '../renderer/index.html')
const devUrl = process.env.ELECTRON_RENDERER_URL
function trusted(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  return !!window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
    && (devUrl ? event.senderFrame?.url.startsWith(`${new URL(devUrl).origin}/`) : event.senderFrame?.url === pathToFileURL(rendererFile).toString()) === true
}
function createWindow(): void {
  window = new BrowserWindow({ width: 1460, height: 950, minWidth: 1080, minHeight: 700, show: false,
    title: 'Gitea 工作管理工具', backgroundColor: '#f4f7fb', icon,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  window.setMenuBarVisibility(false)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.on('close', event => {
    if (dirty && dialog.showMessageBoxSync(window!, { type: 'question', title: '存在未保存内容', message: '还有未保存的修改或评论，确定放弃并退出？', buttons: ['继续编辑', '放弃并退出'], defaultId: 0, cancelId: 0 }) !== 1) event.preventDefault()
  })
  window.once('ready-to-show', () => { if (!process.env.TASKFLOW_TEST_HIDE) window?.show() })
  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(rendererFile)
}
void app.whenReady().then(async () => {
  await config.load()
  for (const [name, handler] of Object.entries(operations)) {
    ipcMain.handle(`taskflow:${name}`, async (event, ...args): Promise<Result<unknown>> => {
      if (!trusted(event)) return { ok: false, error: { code: 'FORBIDDEN', message: '调用来源无效。' } }
      try { return { ok: true, data: await (handler as (...params: unknown[]) => unknown)(...args) } }
      catch (error) { return { ok: false, error: error instanceof ApiError ? { code: error.code, message: error.message, status: error.status } : { code: 'INTERNAL', message: '操作未完成，请检查配置或重新尝试。' } } }
    })
  }
  ipcMain.on('taskflow:dirty', (event, value) => { if (trusted(event)) dirty = value === true })
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})
app.on('window-all-closed', () => { backend.dispose(); if (process.platform !== 'darwin') app.quit() })
