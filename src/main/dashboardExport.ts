import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import { dashboardExportName, dashboardImageName, dashboardJpegBytes } from '../shared/dashboardExport'
import { ApiError } from './api'

export async function saveDashboardMarkdown(window: BrowserWindow, markdown: unknown): Promise<boolean> {
  if (typeof markdown !== 'string' || !markdown.trim()) throw new ApiError('VALIDATION', '看板内容为空或格式无效。')
  const result = await dialog.showSaveDialog(window, {
    title: '导出数据看板', defaultPath: dashboardExportName('md'), filters: [{ name: 'Markdown 文档', extensions: ['md'] }]
  })
  if (result.canceled || !result.filePath) return false
  try { await writeFile(result.filePath, markdown, 'utf8') }
  catch { throw new ApiError('EXPORT', 'Markdown 保存失败，请检查保存位置的权限或磁盘空间后重试。') }
  return true
}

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
