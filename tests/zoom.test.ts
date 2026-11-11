import { describe, expect, it } from 'vitest'
import { isZoomPercent, parseZoomPreference, zoomOptions } from '../src/shared/zoom'

describe('zoom preferences', () => {
  it('restores every supported percentage', () => {
    for (const value of zoomOptions) {
      expect(isZoomPercent(value)).toBe(true)
      expect(parseZoomPreference(String(value))).toBe(value)
    }
  })
  it('defaults missing or corrupt stored values to 100%', () => {
    for (const value of [null, '', '0', '-100', '200', 'NaN', 'Infinity', '125px']) expect(parseZoomPreference(value)).toBe(100)
    for (const value of ['125', null, {}, 0, 200, NaN, Infinity]) expect(isZoomPercent(value)).toBe(false)
  })
})
