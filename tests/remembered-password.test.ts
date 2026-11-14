import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { rememberPassword, restorePassword } from '../src/web/remembered-password'

it('HTTP 记忆凭据绑定站点、账号、服务地址和浏览器密钥', () => {
  const origin = 'http://work.test:18000'
  const login = { baseUrl: 'https://gitea.test', username: 'test', password: randomBytes(24).toString('hex'), remember: true }
  const { key, sealed } = rememberPassword(origin, login)
  const input = { ...login, password: '' }
  expect(restorePassword(origin, input, key, sealed)).toBe(login.password)
  for (const restore of [
    () => restorePassword('http://other.test', input, key, sealed),
    () => restorePassword(origin, { ...input, username: 'other' }, key, sealed),
    () => restorePassword(origin, { ...input, baseUrl: 'https://other.test' }, key, sealed),
    () => restorePassword(origin, input, rememberPassword(origin, login).key, sealed),
    () => restorePassword(origin, input, undefined, sealed),
    () => restorePassword(origin, input, key, sealed.slice(4))
  ]) expect(restore).toThrow('已保存的登录信息已失效')
})
