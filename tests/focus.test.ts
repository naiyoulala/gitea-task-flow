import { describe, expect, it } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FocusTimer, formatTime, timerSound, type TimerEvent } from '../src/shared/focus/timer'
import { builtInThemes, defaultKeys, defaultPreferences, readPreferences, selectedTheme, themeSchema, validShortcut } from '../src/shared/focus/preferences'
import { FocusShortcuts } from '../src/main/focus/shortcuts'
import { FocusStorage } from '../src/main/focus/storage'

function setup() {
  const events: TimerEvent[] = []
  const sounds: string[] = []
  const prefs = defaultPreferences()
  const timer = new FocusTimer(prefs, (event, state) => {
    events.push(event)
    const sound = timerSound(event, state, prefs)
    if (sound) sounds.push(sound)
  })
  return { events, sounds, timer, prefs }
}

describe('独立专注倒计时', () => {
  it('旧配置默认开启，关闭后取消当前回合和自动开始，重新开启从待机开始', () => {
    const { prefs, timer, events, sounds } = setup()
    const { enabled, ...legacy } = prefs
    expect(enabled).toBe(true)
    expect(readPreferences(legacy)).toEqual(prefs)
    expect(() => readPreferences({ ...legacy, enabled: 'false' })).toThrow()
    const off = readPreferences({ ...legacy, enabled: false, work: 12, autoWork: true })
    const on = { ...off, enabled: true }
    for (const action of ['toggle', 'skip', 'focus'] as const) {
      timer.configure(on)
      timer.action(action, 0)
      expect(timer.state.status).not.toBe('ready')
      timer.configure(off)
      events.length = 0
      timer.action('toggle', 100)
      timer.action('skip', 150)
      timer.advance(3600000, true)
      expect(events).toEqual([])
      expect(sounds).toEqual([])
      timer.configure(on)
      timer.advance(3600001, true)
      expect(timer.state).toEqual({ phase: 'work', status: 'ready', seconds: 720, total: 720 })
    }
    timer.action('toggle', 3600010)
    expect(timer.state.status).toBe('running')
  })

  it('保留亚秒精度，后台延迟按截止时间校准', () => {
    const { timer, events } = setup()
    expect(timer.state).toEqual({ phase: 'work', status: 'ready', seconds: 1800, total: 1800 })
    timer.action('toggle', 0)
    timer.advance(123456)
    expect(formatTime(timer.state.seconds)).toBe('27:57')
    timer.action('toggle', 123999)
    timer.advance(9999999)
    expect(timer.state.seconds).toBe(1677)
    timer.action('toggle', 10000000)
    timer.advance(10000001)
    expect(timer.state.seconds).toBe(1676)
    expect(events).toEqual(['start', 'tick', 'pause', 'resume', 'tick'])
    expect(formatTime(9)).toBe('00:09')
  })

  it('休眠唤醒只完成一次，开始休息延迟 1.5 秒，回到专注默认待机', () => {
    const { timer, sounds } = setup()
    timer.action('toggle', 0)
    timer.advance(36000000)
    timer.advance(36001499)
    expect(timer.state).toMatchObject({ phase: 'rest', status: 'delay', seconds: 300 })
    timer.advance(36001500)
    expect(timer.state.status).toBe('running')
    timer.advance(36301500)
    timer.advance(36400000, true)
    expect(timer.state).toMatchObject({ phase: 'work', status: 'ready', seconds: 1800 })
    expect(sounds).toEqual(['rest', 'work'])
  })

  it('F1 回到专注，跳过切换阶段，两者都不提醒', () => {
    const { timer, sounds } = setup()
    timer.action('toggle', 0)
    timer.action('focus', 8000)
    expect(timer.state).toMatchObject({ phase: 'work', seconds: 1800, status: 'ready' })
    timer.action('skip', 9000)
    expect(timer.state.phase).toBe('rest')
    timer.action('focus', 9200)
    timer.advance(16000)
    expect(timer.state).toMatchObject({ phase: 'work', status: 'ready' })
    expect(sounds).toEqual([])
  })

  it('重置和手动暂停均不会被延迟启动覆盖', () => {
    const { timer } = setup()
    timer.action('skip', 0)
    timer.action('reset', 100)
    timer.advance(3000)
    expect(timer.state).toMatchObject({ phase: 'rest', status: 'ready' })
    timer.action('skip', 4000)
    timer.action('skip', 5000)
    timer.action('toggle', 5100)
    timer.action('toggle', 5200)
    timer.advance(7000)
    expect(timer.state.status).toBe('paused')
  })

  it('操作后自动开始仅用于回到专注，重置取消等待', () => {
    const { timer, prefs } = setup()
    timer.configure({ ...prefs, autoWork: true, autoRest: false })
    timer.advance(1, true)
    expect(timer.state.status).toBe('ready')
    timer.action('skip', 2)
    timer.advance(5000, true)
    expect(timer.state.status).toBe('ready')
    timer.action('skip', 5100)
    expect(timer.listening).toBe(true)
    timer.action('reset', 5200)
    timer.advance(6000, true)
    expect(timer.state.status).toBe('ready')
    timer.action('focus', 6100)
    timer.advance(9000, true)
    timer.advance(10000, true)
    expect(timer.state.seconds).toBe(1799)
  })

  it('休息到期后等待首次操作，手动暂停或取消自动专注后忽略输入', () => {
    const { timer, prefs, events } = setup()
    timer.configure({ ...prefs, autoWork: true })
    timer.action('skip', 0)
    timer.advance(1500)
    timer.advance(301500, true)
    timer.advance(600000)
    expect(timer.state).toMatchObject({ phase: 'work', status: 'waiting', seconds: 1800 })
    timer.advance(600001, true)
    expect(timer.state.status).toBe('running')
    timer.action('toggle', 600010)
    timer.advance(600020, true)
    expect(timer.state.status).toBe('paused')
    timer.action('focus', 600030)
    timer.configure(prefs)
    timer.advance(600040, true)
    expect(timer.state.status).toBe('ready')
    expect(events).toEqual(['skip', 'start', 'finish', 'start', 'pause', 'focus', 'reset'])
  })

  it('旧设置去掉托盘选项并保留固定主题，跟随系统可切换亮暗并恢复原主题', () => {
    const { followSystem, ...legacy } = defaultPreferences()
    const saved = readPreferences({ ...legacy, work: 42, autoWork: true, theme: builtInThemes[0].name, closeToTray: true, minimizeToTray: false })
    expect(saved).toEqual({ ...legacy, work: 42, autoWork: true, theme: builtInThemes[0].name, followSystem })
    for (const dark of [true, false]) {
      expect(selectedTheme(saved, dark).name).toBe(saved.theme)
      expect(selectedTheme({ ...saved, followSystem: true }, dark).name).toBe(dark ? 'Pomotroid' : 'GitHub')
    }
  })

  it('旧配置使用中号悬浮窗，切换大小不会重置当前计时', () => {
    const { timer, prefs } = setup()
    const { stripSize, ...legacy } = prefs
    expect(stripSize).toBe('medium')
    expect(readPreferences({ ...legacy, work: 42 })).toEqual({ ...prefs, work: 42 })
    timer.action('toggle', 0)
    timer.advance(5000)
    for (const size of ['large', 'medium', 'small']) {
      const next = readPreferences({ ...prefs, stripSize: size })
      expect(next.stripSize).toBe(size)
      timer.configure(next)
      expect(timer.state).toMatchObject({ status: 'running', seconds: 1795 })
    }
    expect(() => readPreferences({ ...prefs, stripSize: 'invalid' })).toThrow()
  })

  it('旧配置默认提醒 8 秒，自定义提醒时长不会重置计时', () => {
    const { timer, prefs } = setup()
    const { reminderSeconds, ...legacy } = prefs
    expect(reminderSeconds).toBe(8)
    expect(readPreferences({ ...legacy, work: 42 })).toEqual({ ...prefs, work: 42 })
    for (const seconds of [1, 12, 60]) {
      expect(readPreferences({ ...prefs, reminderSeconds: seconds }).reminderSeconds).toBe(seconds)
    }
    for (const seconds of [0, 61, 1.5, null, '8']) {
      expect(() => readPreferences({ ...prefs, reminderSeconds: seconds })).toThrow()
    }
    timer.action('toggle', 0)
    timer.advance(5000)
    timer.configure({ ...prefs, reminderSeconds: 15 })
    expect(timer.state).toMatchObject({ status: 'running', seconds: 1795 })
  })

  it('只在修改当前时长时重置，音效按阶段开关并尊重静音', () => {
    const { timer, prefs } = setup()
    timer.action('toggle', 0)
    timer.advance(1000)
    timer.configure({ ...prefs, rest: 9 })
    expect(timer.state.seconds).toBe(1799)
    expect(timerSound('tick', timer.state, { ...prefs, tickRest: true })).toBeUndefined()
    expect(timerSound('tick', timer.state, { ...prefs, tickWork: true })).toBe('tick')
    expect(timerSound('finish', timer.state, { ...prefs, volume: 0 })).toBeUndefined()
    timer.configure({ ...prefs, work: 90 })
    expect(timer.state).toMatchObject({ status: 'ready', seconds: 5400 })
  })

  it('保留 17 套主题，拒绝无效范围、样式注入和重复键', () => {
    expect(builtInThemes).toHaveLength(17)
    for (const theme of builtInThemes) expect(themeSchema.parse(theme).name).toBe(theme.name)
    const prefs = defaultPreferences()
    for (const work of [0, 91, 1.3]) expect(() => readPreferences({ ...prefs, work })).toThrow()
    expect(() => readPreferences({ ...prefs, keys: { ...prefs.keys, toggle: prefs.keys.reset } })).toThrow('重复')
    const theme = { name: '自定义', colors: { ...builtInThemes[0].colors, '--color-accent': 'url(test)' } }
    expect(() => readPreferences({ ...prefs, customThemes: [theme] })).toThrow()
    expect(validShortcut('Control+Shift+F12')).toBe(true)
    expect(validShortcut('Space')).toBe(false)
  })

  it('只持久化偏好和位置，活动日志保留 14 天且不清理其他文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'taskflow-focus-'))
    try {
      const storage = new FocusStorage(dir)
      const prefs = { ...defaultPreferences(), volume: 0, theme: 'GitHub' }
      storage.save(prefs, { x: -1200, y: 55 })
      expect(storage.load()).toEqual({ prefs, position: { x: -1200, y: 55 } })
      await writeFile(join(dir, 'focus-2026-01-01.log'), '')
      await writeFile(join(dir, 'focus-2026-01-02.log'), '')
      await writeFile(join(dir, 'another.log'), '')
      await storage.log('start', setup().timer.state, new Date('2026-01-15T02:00:00Z'))
      expect((await readdir(dir)).sort()).toEqual(['another.log', 'focus-2026-01-02.log', 'focus-2026-01-15.log', 'focus.json', 'themes'])
      expect(await readFile(join(dir, 'focus-2026-01-15.log'), 'utf8')).toContain('start work')
      await writeFile(join(dir, 'focus.json'), '{}')
      expect(storage.load().prefs).toEqual(defaultPreferences())
      await writeFile(join(dir, 'themes', 'test.json'), JSON.stringify({ ...builtInThemes[0], name: '测试主题' }))
      await writeFile(join(dir, 'themes', 'broken.json'), '{')
      expect(storage.load().prefs.customThemes.map(theme => theme.name)).toEqual(['测试主题'])
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('全局快捷键注册', () => {
  it('冲突仅影响单个键，改键失败或保存失败保留原键，释放时不碰其他快捷键', () => {
    const listeners = new Map<string, () => void>([['Alt+X', () => {}]])
    const events: string[] = []
    const keys = new FocusShortcuts({
      register(key, callback) {
        if (listeners.has(key)) return false
        listeners.set(key, callback)
        return true
      },
      unregister: key => listeners.delete(key)
    }, action => events.push(action))
    keys.apply({ ...defaultKeys, focus: 'Alt+X' })
    expect(keys.conflicts({ ...defaultKeys, focus: 'Alt+X' })).toEqual(['Alt+X'])
    keys.apply(defaultKeys)
    expect(() => keys.apply({ ...defaultKeys, focus: 'Alt+A', reset: 'Alt+X' }, () => {}, defaultKeys)).toThrow('占用')
    expect(listeners.has('Alt+A')).toBe(false)
    expect(() => keys.apply({ ...defaultKeys, toggle: 'Control+P' }, () => { throw new Error('disk') }, defaultKeys)).toThrow('disk')
    expect(listeners.has('Control+P')).toBe(false)
    listeners.get('Control+F3')!()
    keys.apply({ ...defaultKeys, focus: 'Control+F3', toggle: 'Control+F1' })
    listeners.get('Control+F3')!()
    listeners.get('Control+F1')!()
    expect(events).toEqual(['toggle', 'focus', 'toggle'])
    keys.clear()
    expect([...listeners.keys()]).toEqual(['Alt+X'])
  })
})
