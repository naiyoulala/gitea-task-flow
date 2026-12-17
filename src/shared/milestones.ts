import { calendarDate, localDay, weekFriday, weekMonday } from './dates'
import type { Milestone } from './types'

export function weeklyMilestone(milestones: Milestone[], weekOffset: 0 | 1, now = new Date()): Milestone | undefined {
  const title = weekFriday(weekOffset, now)
  return milestones.find(m => m.state === 'open' && m.title === title)
}

export function fridayMilestone(value: string): { title: string; description: string; dueDate: string } | undefined {
  if (calendarDate(value) !== value || !value) return
  const friday = new Date(`${value}T12:00:00Z`)
  if (friday.getUTCDay() !== 5) return
  friday.setUTCDate(friday.getUTCDate() + 2)
  return { title: value, description: '', dueDate: friday.toISOString().slice(0, 10) }
}
export function milestoneTiming(value: string | null | undefined, now = new Date()): '' | 'overdue' | 'this-week' {
  const day = calendarDate(value)
  if (!day) return ''
  if (day < localDay(now)) return 'overdue'
  const monday = weekMonday(now)
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6)
  return day >= localDay(monday) && day <= localDay(sunday) ? 'this-week' : ''
}
