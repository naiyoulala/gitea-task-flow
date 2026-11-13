import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import { dashboardImageName, dashboardJpegBytes } from '../shared/dashboardExport'
import { ApiError } from './api'

export async function saveDashboardImage(window: BrowserWindow, dataUrl: unknown): Promise<boolean> {
  let bytes: Uint8Array
  try {
    bytes = dashboardJpegBytes(dataUrl)
    if (nativeImage.createFromBuffer(Buffer.from(bytes)).isEmpty()) throw new Error('导出图片无法读取。')
  } catch (error) { throw new ApiError('VALIDATION', (error as Error).message) }
  const result = await dialog.showSaveDialog(window, { title: '导出数据看板', defaultPath: dashboardImageName(), filters: [{ name: 'JPEG 图片', extensions: ['jpg', 'jpeg'] }] })
  if (result.canceled || !result.filePath) return false
  try { await writeFile(result.filePath, bytes) }
  catch { throw new ApiError('EXPORT', '图片保存失败，请检查保存位置的权限或磁盘空间后重试。') }
  return true
}
