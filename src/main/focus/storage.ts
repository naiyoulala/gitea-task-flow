import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { appendFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { builtInThemes, defaultPreferences, readPreferences, themeSchema, type FocusPreferences } from '../../shared/focus/preferences'
import type { TimerEvent, TimerState } from '../../shared/focus/timer'

export interface Point { x: number; y: number }
export class FocusStorage {
  private readonly path: string
  private logDay = ''

  constructor(private readonly folder: string) {
    this.path = join(folder, 'focus.json')
  }

  load(): { prefs: FocusPreferences; position?: Point } {
    let prefs = defaultPreferences()
    let position: Point | undefined
    try {
      const stored = JSON.parse(readFileSync(this.path, 'utf8'))
      prefs = readPreferences(stored.prefs)
      const point = stored.position
      if (Number.isSafeInteger(point?.x) && Number.isSafeInteger(point?.y)) position = { x: point.x, y: point.y }
    } catch { /* First launch or unreadable preferences. */ }
    // Only this application's profile is consulted. Never read another app's settings.
    const directory = join(this.folder, 'themes')
    try {
      mkdirSync(directory, { recursive: true })
      const custom = new Map(prefs.customThemes.map(theme => [theme.name, theme]))
      for (const file of readdirSync(directory, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue
        try {
          const path = join(directory, file.name)
          if (statSync(path).size > 65536) continue
          const theme = themeSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
          if (!builtInThemes.some(item => item.name === theme.name) && (custom.has(theme.name) || custom.size < 100)) custom.set(theme.name, theme)
        } catch { /* Ignore only the invalid theme. */ }
      }
      prefs.customThemes = [...custom.values()]
    } catch { /* User may have a read-only profile. */ }
    return { prefs, position }
  }

  save(prefs: FocusPreferences, position?: Point): void {
    try {
      mkdirSync(this.folder, { recursive: true })
      writeFileSync(this.path + '.tmp', JSON.stringify({ prefs, position }))
      renameSync(this.path + '.tmp', this.path)
    } catch { throw new Error('无法保存倒计时设置，请检查本地目录的写入权限。') }
  }

  async log(event: Exclude<TimerEvent, 'tick'>, state: TimerState, now = new Date()): Promise<void> {
    const stamp = now.toISOString()
    const day = stamp.slice(0, 10)
    if (this.logDay !== day) {
      const cutoff = new Date(now.getTime() - 13 * 86400000).toISOString().slice(0, 10)
      const files = await readdir(this.folder)
      this.logDay = day
      for (const file of files) {
        if (/^focus-\d{4}-\d{2}-\d{2}\.log$/.test(file) && file.slice(6, 16) < cutoff) await unlink(join(this.folder, file))
      }
    }
    await appendFile(join(this.folder, 'focus-' + day + '.log'), [stamp, event, state.phase, state.status, state.seconds].join(' ') + '\n')
  }
}
