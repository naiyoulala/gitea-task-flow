import { z } from 'zod'
import themes from './themes.json'

const color = z.string().regex(/^#[\da-f]{6}$/i)
export const themeSchema = z.object({
  name: z.string().trim().min(1).max(64),
  colors: z.object({
    '--color-background': color,
    '--color-background-light': color,
    '--color-foreground': color,
    '--color-focus-round': color,
    '--color-short-round': color,
    '--color-accent': color
  })
})
export type FocusTheme = z.infer<typeof themeSchema>
export const builtInThemes: FocusTheme[] = themes
export const defaultKeys = { focus: 'Control+F1', reset: 'Control+F2', toggle: 'Control+F3' }
export type Shortcut = keyof typeof defaultKeys
export const shortcutNames: Record<Shortcut, string> = { focus: '跳到下次专注', reset: '重置当前回合', toggle: '开始 / 暂停 / 继续' }
export const shortcutActions = Object.keys(defaultKeys) as Shortcut[]

const keyPattern = /^(?:Control\+)?(?:Super\+)?(?:Shift\+)?(?:Alt\+)?(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Tab|Plus|[.,/;'=\x60\[\]\\-])$/
export function validShortcut(key: string): boolean {
  return keyPattern.test(key) && (/^(Control|Super|Alt)\+/.test(key) || key.includes('Alt+') || /^(Shift\+)?F\d+$/.test(key))
}

export function keyFromEvent(event: KeyboardEvent): string {
  const aliases: Record<string, string> = { ' ': 'Space', '+': 'Plus', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }
  const key = aliases[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key)
  return [event.ctrlKey && 'Control', event.metaKey && 'Super', event.shiftKey && 'Shift', event.altKey && 'Alt', key].filter(Boolean).join('+')
}
export function displayKey(key: string): string { return key.replace('Control+', 'Ctrl+') }

const minutes = z.number().int().min(1).max(90)
export const reminderDuration = { min: 1, max: 60, default: 8 } as const
const accelerator = z.string().max(64).refine(validShortcut)
// Strip obsolete options when reading preferences saved by earlier versions.
const preferences = z.object({
  enabled: z.boolean().default(true),
  work: minutes, rest: minutes, autoRest: z.boolean(), autoWork: z.boolean(),
  tickWork: z.boolean(), tickRest: z.boolean(), volume: z.number().int().min(0).max(100),
  notifications: z.boolean(), repeats: z.number().int().positive(),
  reminderSeconds: z.number().int().min(reminderDuration.min).max(reminderDuration.max).default(reminderDuration.default),
  stripSize: z.enum(['small', 'medium', 'large']).default('medium'),
  pinned: z.boolean(), unpinRest: z.boolean(), followSystem: z.boolean().default(false),
  theme: z.string().max(64), customThemes: z.array(themeSchema).max(100),
  keys: z.strictObject({ focus: accelerator, reset: accelerator, toggle: accelerator })
})
export type FocusPreferences = z.infer<typeof preferences>
export function defaultPreferences(): FocusPreferences {
  return {
    enabled: true,
    work: 30, rest: 5, autoRest: true, autoWork: false,
    tickWork: false, tickRest: false, volume: 100, notifications: true, repeats: 1,
    reminderSeconds: reminderDuration.default, stripSize: 'medium',
    pinned: false, unpinRest: false, followSystem: false,
    theme: 'Pomotroid', customThemes: [], keys: { ...defaultKeys }
  }
}

export function readPreferences(value: unknown): FocusPreferences {
  const result = preferences.safeParse(value)
  if (!result.success) throw new Error('倒计时设置无效，请检查时长、主题和快捷键。')
  const prefs = result.data
  if (new Set(Object.values(prefs.keys)).size !== shortcutActions.length) throw new Error('三个快捷键不能重复。')
  const names = [...builtInThemes, ...prefs.customThemes].map(theme => theme.name)
  if (!names.includes(prefs.theme) || new Set(names).size !== names.length) throw new Error('主题名称重复或不存在。')
  return prefs
}

export function selectedTheme(prefs: FocusPreferences, systemDark: boolean): FocusTheme {
  const name = prefs.followSystem ? (systemDark ? 'Pomotroid' : 'GitHub') : prefs.theme
  return [...builtInThemes, ...prefs.customThemes].find(theme => theme.name === name)!
}
