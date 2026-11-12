import type { Plugin } from 'vite'
import { ApiError } from '../main/api'
import { createOperations } from '../main/operations'
import { MemoryConfig } from './memory-config'
import { FileChangeStorage } from '../main/issueChanges'
import { resolve } from 'node:path'

export function devApi(): Plugin {
  return {
    name: 'taskflow-web-development-api',
    apply: 'serve',
    configureServer(server) {
      const backend = createOperations(new MemoryConfig(), async () => {}, new FileChangeStorage(process.env.TASKFLOW_CHANGE_DATA || resolve('.cache/web-issue-changes')))
      server.httpServer?.once('close', () => backend.dispose())
      server.middlewares.use('/__taskflow', async (request, response) => {
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.setHeader('Cache-Control', 'no-store')
        const send = (data: unknown, status = 200) => { response.statusCode = status; response.end(JSON.stringify(data)) }
        try {
          const expectedOrigin = `http://127.0.0.1:${request.socket.localPort}`
          if (request.method !== 'POST' || request.headers.origin !== expectedOrigin || request.headers.host !== new URL(expectedOrigin).host || request.headers['x-taskflow-client'] !== 'web-dev') {
            send({ ok: false, error: { code: 'FORBIDDEN', message: '仅允许本地开发页面调用此接口。' } }, 403); return
          }
          const chunks: Buffer[] = []; let size = 0
          for await (const chunk of request) {
            size += chunk.length
            if (size > 15 * 1024 * 1024) throw new ApiError('VALIDATION', '提交内容超出限制，单个附件不得超过 10 MB。')
            chunks.push(Buffer.from(chunk))
          }
          const { method, args } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { method: string; args: unknown[] }
          if (!Object.hasOwn(backend.methods, method) || !Array.isArray(args)) throw new ApiError('VALIDATION', '业务方法无效。')
          const handler = backend.methods[method as keyof typeof backend.methods] as (...values: unknown[]) => unknown
          send({ ok: true, data: await handler(...args) })
        } catch (error) {
          send({ ok: false, error: error instanceof ApiError ? { code: error.code, message: error.message, status: error.status } : { code: 'INTERNAL', message: '操作未完成，请检查配置或重新尝试。' } })
        }
      })
    }
  }
}
