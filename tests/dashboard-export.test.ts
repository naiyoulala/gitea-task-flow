import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { dashboardImageName, dashboardImageSize, dashboardJpegBytes } from '../src/shared/dashboardExport'
import { saveDashboardImage } from '../src/main/dashboardExport'

const mocks = vi.hoisted(() => ({ save: vi.fn(), write: vi.fn(), empty: vi.fn() }))
vi.mock('electron', () => ({ dialog: { showSaveDialog: mocks.save }, nativeImage: { createFromBuffer: () => ({ isEmpty: mocks.empty }) } }))
vi.mock('node:fs/promises', () => ({ writeFile: mocks.write }))
const jpeg = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 224, 0, 0, 255, 217]).toString('base64')}`
const window = {} as BrowserWindow
beforeEach(() => { vi.resetAllMocks(); mocks.empty.mockReturnValue(false); mocks.write.mockResolvedValue(undefined) })

describe('dashboard image export', () => {
  it('keeps long images complete within memory and dimension limits', () => {
    expect(dashboardImageSize(1200, 2000)).toEqual({ width: 2400, height: 4000 })
    const size = dashboardImageSize(2400, 14000)
    expect(size.height).toBeLessThanOrEqual(16384)
    expect(size.width * size.height).toBeLessThanOrEqual(32_000_000)
    expect(size.width / size.height).toBeCloseTo(2400 / 14000, 3)
    for (const [width, height] of [[0, 100], [NaN, 100], [100, Infinity], [1200, 40000]]) expect(() => dashboardImageSize(width, height)).toThrow()
  })
  it('rejects malformed and non-JPEG payloads', () => {
    expect(dashboardJpegBytes(jpeg).length).toBe(8)
    for (const value of [null, '', 'data:image/png;base64,AAAA', 'data:image/jpeg;base64,!!!!', 'data:image/jpeg;base64,AAAA', jpeg.slice(0, -4)]) expect(() => dashboardJpegBytes(value)).toThrow()
    expect(dashboardImageName(new Date(2026, 10, 13, 8, 9, 3))).toBe('数据看板-20261113-080903.jpg')
  })
  it('writes only to the path chosen in the save dialog', async () => {
    mocks.save.mockResolvedValue({ canceled: false, filePath: '/mock/chosen.jpg' })
    expect(await saveDashboardImage(window, jpeg)).toBe(true)
    expect(mocks.write).toHaveBeenCalledWith('/mock/chosen.jpg', dashboardJpegBytes(jpeg))
  })
  it('does not write on cancellation or invalid image data', async () => {
    mocks.save.mockResolvedValue({ canceled: true })
    expect(await saveDashboardImage(window, jpeg)).toBe(false)
    expect(mocks.write).not.toHaveBeenCalled()
    mocks.save.mockClear(); mocks.empty.mockReturnValue(true)
    await expect(saveDashboardImage(window, jpeg)).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(mocks.save).not.toHaveBeenCalled()
  })
  it('reports save failure so the user can retry', async () => {
    mocks.save.mockResolvedValue({ canceled: false, filePath: '/mock/chosen.jpg' })
    mocks.write.mockRejectedValueOnce(new Error('disk full'))
    await expect(saveDashboardImage(window, jpeg)).rejects.toMatchObject({ code: 'EXPORT' })
    expect(await saveDashboardImage(window, jpeg)).toBe(true)
  })
})
