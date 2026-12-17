import { expect, it } from 'vitest'
import { issueDeadline, localDay, weekFriday } from '../src/shared/dates'

it('截止时间按自然周选择周五，周末不跳周，下周五可跨年', () => {
  const saturday = new Date(2026, 11, 26)
  expect(weekFriday(0, saturday)).toBe('2026-12-25')
  expect(weekFriday(1, saturday)).toBe('2027-01-01')
  expect(weekFriday(0, new Date(2026, 11, 28))).toBe('2027-01-01')
})

it('按本地自然日跨年倒计时，提前 6 天至截止当天均提示临期', () => {
  const today = localDay(new Date(2026, 11, 31, 23, 59))
  expect(issueDeadline('2027-01-07', 'open', today)).toEqual({ text: '2027-01-07 截止', tone: '' })
  for (let days = 1; days <= 6; days++) {
    expect(issueDeadline(`2027-01-0${days}`, 'open', today)).toEqual({ text: `剩余 ${days} 天`, tone: 'soon' })
  }
  expect(issueDeadline(today, 'open', today)).toEqual({ text: '今天截止', tone: 'soon' })
  expect(issueDeadline('2026-12-30', 'open', today)).toEqual({ text: '已逾期 1 天', tone: 'overdue' })
  expect(issueDeadline('2026-12-30', 'closed', today)).toEqual({ text: '2026-12-30 截止', tone: '' })
})
