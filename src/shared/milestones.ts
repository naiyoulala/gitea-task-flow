// Treat deadlines as calendar dates, without UTC-to-local date shifts.
export function milestoneDate(value?: string | null): string {
  const day = value?.slice(0, 10) || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0001')) return ''
  const parsed = new Date(`${day}T12:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : ''
}
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
export function fridayMilestone(value: string): { title: string; description: string; dueDate: string } | undefined {
  if (milestoneDate(value) !== value || !value) return
  const friday = new Date(`${value}T12:00:00Z`)
  if (friday.getUTCDay() !== 5) return
  friday.setUTCDate(friday.getUTCDate() + 2)
  return { title: value, description: '', dueDate: friday.toISOString().slice(0, 10) }
}
export function milestoneTiming(value: string | null | undefined, now = new Date()): '' | 'overdue' | 'this-week' {
  const day = milestoneDate(value)
  if (!day) return ''
  if (day < localDay(now)) return 'overdue'
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7)
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6)
  return day >= localDay(monday) && day <= localDay(sunday) ? 'this-week' : ''
}
