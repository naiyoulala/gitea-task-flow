import { expect, it } from 'vitest'
import { fridayMilestone, milestoneTiming } from '../src/shared/milestones'
import { calendarDate } from '../src/shared/dates'

it('按本地周一至周日判断当周，过期优先红色，今天仍为绿色', () => {
  const now = new Date(2026, 10, 11, 12)
  expect(milestoneTiming('2026-11-06', now)).toBe('overdue')
  expect(milestoneTiming('2026-11-09', now)).toBe('overdue')
  expect(milestoneTiming('2026-11-11', now)).toBe('this-week')
  expect(milestoneTiming('2026-11-13', now)).toBe('this-week')
  expect(milestoneTiming('2026-11-15', now)).toBe('this-week')
  expect(milestoneTiming('2026-11-16', now)).toBe('')
  expect(milestoneTiming('2026-11-15', new Date(2026, 10, 15, 23, 59))).toBe('this-week')
  expect(milestoneTiming('2026-11-15', new Date(2026, 10, 16))).toBe('overdue')
})
it('跨年周及无效日期不发生时区偏移', () => {
  expect(milestoneTiming('2027-01-03', new Date(2026, 11, 30))).toBe('this-week')
  expect(calendarDate('2026-11-13T23:00:00-08:00')).toBe('2026-11-13')
  expect(calendarDate('2026-02-30')).toBe('')
  expect(milestoneTiming('0001-01-01T00:00:00Z')).toBe('')
  expect(milestoneTiming(null)).toBe('')
})
it('新建里程碑只能选周五，名称为当天、截止日期为周日且描述为空', () => {
  expect(fridayMilestone('2026-11-13')).toEqual({ title: '2026-11-13', description: '', dueDate: '2026-11-15' })
  for (const day of ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-14', '2026-11-15', '', '2026-02-30', '2026-11-13T00:00:00Z']) expect(fridayMilestone(day)).toBeUndefined()
})
it('周日推算覆盖跨月、跨年和闰年', () => {
  expect(fridayMilestone('2026-01-30')?.dueDate).toBe('2026-02-01')
  expect(fridayMilestone('2027-12-31')?.dueDate).toBe('2028-01-02')
  expect(fridayMilestone('2036-02-29')?.dueDate).toBe('2036-03-02')
})
