import { BrowserWindow } from 'electron'
import { dashboardJpegBytes } from '../../shared/dashboardExport'
import type { DashboardData } from '../../shared/types'
import { ApiError } from '../api'

export function dashboardRenderer(preload: string, rendererFile: string, devUrl?: string) {
  let busy = false
  return async (data: DashboardData, signal: AbortSignal): Promise<Uint8Array> => {
    signal.throwIfAborted()
    if (busy) throw new ApiError('BUSY', '另一张看板正在导出。')
    const view = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: {
      preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      additionalArguments: ['--taskflow-dashboard-export']
    } })
    busy = true
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', event => event.preventDefault())
    const timeout = AbortSignal.timeout(30000)
    const lifetime = AbortSignal.any([signal, timeout])
    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        const fail = () => reject(new ApiError('CANCELLED', '导出窗口已关闭、授权已结束或渲染超时。'))
        lifetime.addEventListener('abort', fail, { once: true })
        view.once('closed', () => { lifetime.removeEventListener('abort', fail); fail() })
        view.webContents.once('render-process-gone', fail)
        view.webContents.ipc.handle('dashboard:data', () => data)
        view.webContents.ipc.once('dashboard:result', (_, result) => {
          try {
            lifetime.throwIfAborted()
            if (typeof result?.error === 'string') throw new ApiError('EXPORT', result.error)
            resolve(dashboardJpegBytes(result?.image))
          } catch (error) { reject(error) }
        })
        const loaded = devUrl ? view.loadURL(devUrl) : view.loadFile(rendererFile)
        loaded.catch(reject)
      })
    } finally { busy = false; if (!view.isDestroyed()) view.destroy() }
  }
}
