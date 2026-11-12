import { expect, it } from 'vitest'
import { visibleToolbarItems } from '../src/shared/toolbar'

it('所有控件恰好放下时不预留更多按钮，溢出时为按钮和间距留足空间', () => {
  expect(visibleToolbarItems(237, [120, 105])).toBe(2)
  expect(visibleToolbarItems(231, [120, 105])).toBe(2)
  expect(visibleToolbarItems(230, [120, 105])).toBe(1)
  expect(visibleToolbarItems(157, [120, 105])).toBe(0)
  expect(visibleToolbarItems(158, [120, 105])).toBe(1)
})
it('新增日期控件和极窄空间都按顺序折叠，恢复宽度后全部展开', () => {
  const widths = [120, 105, 220, 112, 110, 125, 75, 32]
  expect(visibleToolbarItems(400, widths)).toBe(2)
  expect(visibleToolbarItems(675, widths)).toBe(4)
  expect(visibleToolbarItems(32, widths)).toBe(0)
  expect(visibleToolbarItems(1200, widths)).toBe(widths.length)
  expect(visibleToolbarItems(0, [])).toBe(0)
})
