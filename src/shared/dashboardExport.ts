const jpegPrefix = 'data:image/jpeg;base64,'
export const maxDashboardImageBytes = 32 * 1024 * 1024

export function dashboardImageSize(width: number, height: number): { width: number; height: number } {
  if (![width, height].every(value => Number.isFinite(value) && value > 0)) throw new Error('看板尺寸无效，请重新打开看板后重试。')
  // Bound canvas allocation while keeping the entire dashboard in the image.
  const scale = Math.min(2, 16384 / width, 16384 / height, Math.sqrt(32_000_000 / width / height))
  if (scale < 0.5) throw new Error('看板内容过多，请缩小项目或筛选范围后再导出。')
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

export function dashboardJpegBytes(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !value.startsWith(jpegPrefix) || value.length > jpegPrefix.length + Math.ceil(maxDashboardImageBytes / 3) * 4) throw new Error('导出图片无效或超过 32 MB，请缩小筛选范围后重试。')
  const base64 = value.slice(jpegPrefix.length)
  if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('导出图片格式无效。')
  const binary = atob(base64)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  if (bytes.length > maxDashboardImageBytes || bytes.length < 5 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new Error('导出图片不是有效的 JPEG。')
  return bytes
}

export function dashboardImageName(now = new Date()): string {
  return dashboardExportName('jpg', now)
}

export function dashboardExportName(extension: 'jpg' | 'md', now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `数据看板-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${extension}`
}
