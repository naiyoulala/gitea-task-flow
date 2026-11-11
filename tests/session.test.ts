import { describe, expect, it } from 'vitest'
import { SessionGuard } from '../src/main/session'
describe('会话保护', () => {
  it('切换仓库或账号使旧上下文失效', () => {
    const guard = new SessionGuard(), old = guard.change('team/a'); guard.change('team/b')
    expect(() => guard.check(old)).toThrow(); const current = guard.context(); guard.change(); expect(() => guard.check(current)).toThrow()
  })
  it('阻止重复提交和提交期间切换，失败后允许重新操作', async () => {
    const guard = new SessionGuard(), context = guard.change('team/repo')
    let finish!: () => void
    const pending = guard.write(context, () => new Promise<void>(resolve => { finish = resolve }))
    await expect(guard.write(context, async () => 2)).rejects.toMatchObject({ code: 'BUSY' })
    expect(() => guard.change('team/other')).toThrow(); finish(); await pending
    await expect(guard.write(context, async () => { throw new Error('failed') })).rejects.toThrow()
    expect(await guard.write(context, async () => 3)).toBe(3)
  })
})
