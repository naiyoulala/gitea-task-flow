import { expect, it } from 'vitest'
import { MemoryConfig } from '../src/web/memory-config'
import { connection } from './fixtures'
it('Web 会话保留浏览器的记忆选项，公开配置不包含密码，退出后清除', async () => {
  const config = new MemoryConfig()
  await config.save({ ...connection, remember: true })
  await config.select('team/repo')
  expect(config.public()).toEqual({ baseUrl: connection.baseUrl, username: connection.username, hasPassword: true, remember: true, repository: 'team/repo', selectedRepositories: ['team/repo'] })
  expect(JSON.stringify(config.public())).not.toContain(connection.password)
  expect(config.connection({ ...connection, password: '' }).password).toBe(connection.password)
  expect(config.connection({ ...connection, username: 'different', password: '' }).password).toBe('')
  await config.logout(); expect(config.connection().password).toBe('')
  expect(new MemoryConfig().public().hasPassword).toBe(false)
})

