import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomBytes, randomInt } from 'node:crypto'
import { Writable } from 'node:stream'
import { ApiError, normalizeBaseUrl } from '../main/api'
import { changeScope, validState, type ChangeState, type ChangeStorage } from '../main/issueChanges'
import { createOperations } from '../main/operations'
import { MemoryConfig } from './memory-config'
import { rememberPassword, restorePassword } from './remembered-password'
import type { ConnectionInput } from '../shared/types'

// One live tracker per browser session. Return changed baselines to the browser
// for persistence, and accept its saved baseline only before a tracker first loads it.
class BrowserChanges implements ChangeStorage {
  private states = new Map<string, ChangeState>()
  private saved = new Map<string, ChangeState>()
  seed(key: string, state: unknown) {
    if (!this.states.has(key) && validState(state)) this.states.set(key, state)
  }
  async load(key: string) { return { state: this.states.get(key) } }
  async save(key: string, state: ChangeState, check: () => void) {
    check()
    this.states.set(key, state)
    this.saved.set(key, state)
  }
  // Include the current revision until a caller has durably stored it. This also
  // recovers a lost response without replaying a Gitea write.
  updates(known: Record<string, number>) {
    return Object.fromEntries([...this.saved].filter(([key, state]) => known[key] !== state.revision))
  }
}

function newSession(baseUrl: string) {
  const config = new MemoryConfig(baseUrl)
  const changes = new BrowserChanges()
  const backend = createOperations(config, async () => {}, changes, randomInt(2 ** 46))
  return { config, changes, backend, scopes: {} as Record<string, string>, lastUse: Date.now(), active: 0 }
}

async function readRequest(request: IncomingMessage, maxBytes: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) throw new ApiError('VALIDATION', '提交内容超出限制。', 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new ApiError('VALIDATION', '请求格式无效。', 400) }
}

export function createWebApi(options: { publicOrigin?: string; allowedUrls: string[]; development?: boolean }) {
  const sessions = new Map<string, ReturnType<typeof newSession>>()
  const allowed = options.allowedUrls.map(normalizeBaseUrl)
  const defaultUrl = allowed[0] || 'http://10.52.41.10:3000'
  const ttl = 24 * 60 * 60 * 1000
  function remove(id: string) { sessions.get(id)?.backend.dispose(); sessions.delete(id) }
  const timer = setInterval(() => {
    for (const [id, session] of sessions) if (!session.active && Date.now() - session.lastUse > ttl) remove(id)
  }, 60000).unref()
  return {
    close() { clearInterval(timer); for (const id of sessions.keys()) remove(id) },
    async handle(request: IncomingMessage, response: ServerResponse) {
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      let session: ReturnType<typeof newSession> | undefined
      try {
        const origin = options.publicOrigin || `http://${request.headers.host}`
        if (request.method !== 'POST' || request.headers.origin !== origin || request.headers['x-taskflow-client'] !== 'web'
          || (options.development && !options.publicOrigin && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname))) {
          throw new ApiError('FORBIDDEN', '仅允许同源工作页面调用此接口。', 403)
        }
        const site = new URL(origin)
        const cookieName = `taskflow-session-${site.port || 'default'}`
        const cookies = request.headers.cookie?.split(';').map(item => item.trim()) || []
        const getCookie = (name: string) => cookies.find(item => item.startsWith(name + '='))?.slice(name.length + 1)
        const id = getCookie(cookieName)
        const keyName = `taskflow-remember-${site.port || 'default'}`
        const upload = request.headers['x-taskflow-upload']
        if (upload !== undefined && upload !== 'uploadIssueImage' && upload !== 'uploadIssueAttachment' && upload !== 'uploadCommentAttachment') throw new ApiError('VALIDATION', '附件上传方法无效。')
        if (upload && (!id || !sessions.has(id))) throw new ApiError('AUTH', '会话已结束，请刷新页面重新连接。', 401)
        const { method, args, baseline, revisions = {}, view = '', rememberWithoutWebCrypto, sealedPassword } = await readRequest(request, upload ? Infinity : 16 * 1024 * 1024)
        if (typeof method !== 'string' || !Array.isArray(args) || (upload && method !== upload)) throw new ApiError('VALIDATION', '业务方法无效。')
        if (typeof view !== 'string' || view.length > 64) throw new ApiError('VALIDATION', '页面标识无效。')
        const existing = id ? sessions.get(id) : undefined
        const cookie = (name: string, value: string) => {
          const path = name === keyName ? '/__taskflow' : '/'
          const age = !value ? '; Max-Age=0' : name === keyName ? '; Max-Age=31536000' : ''
          response.appendHeader('Set-Cookie', `${name}=${value}; Path=${path}; HttpOnly; SameSite=Strict${site.protocol === 'https:' ? '; Secure' : ''}${age}`)
        }
        if (!existing && method === 'config') {
          response.end(JSON.stringify({ ok: true, data: new MemoryConfig(defaultUrl).public() }))
          return
        }
        if (!existing && method === 'logout') {
          cookie(cookieName, ''); cookie(keyName, ''); response.end(JSON.stringify({ ok: true })); return
        }
        if (!existing && !['connect', 'testConnection'].includes(method)) throw new ApiError('AUTH', '会话已结束，请刷新页面重新连接。', 401)
        let restored = false
        if ((method === 'connect' || method === 'testConnection') && args[0]) {
          const url = normalizeBaseUrl((args[0] as ConnectionInput).baseUrl)
          if (!options.development && !allowed.includes(url)) throw new ApiError('VALIDATION', '该 Gitea 服务地址未列入部署配置。')
          if (sealedPassword && !args[0].password) {
            args[0].password = restorePassword(origin, args[0], getCookie(keyName), sealedPassword)
            restored = true
          }
        }
        session = existing || newSession(defaultUrl)
        session.active++; session.lastUse = Date.now()
        const methods = session.backend.methods
        if (method === 'previewIssueAttachment') {
          const content = await methods.previewIssueAttachment(args[0], args[1], args[2])
          response.setHeader('Content-Type', 'application/octet-stream')
          response.setHeader('X-Content-Type-Options', 'nosniff')
          response.setHeader('X-Taskflow-Filename', encodeURIComponent(content.name))
          response.end(Buffer.from(content.bytes))
          return
        }
        if (method === 'downloadIssueAttachment') {
          const attachment = await session.backend.prepareIssueAttachment(args[0], args[1], args[2])
          await attachment.download(async body => {
            response.setHeader('Content-Type', 'application/octet-stream')
            response.setHeader('X-Content-Type-Options', 'nosniff')
            await body.pipeTo(Writable.toWeb(response), { preventClose: true })
          })
          response.end()
          return
        }
        if (!Object.hasOwn(methods, method)) throw new ApiError('VALIDATION', '业务方法无效。')
        if (method === 'selectRepository' && Object.hasOwn(session.scopes, args[0])) {
          session.changes.seed(session.scopes[args[0]], baseline)
        }
        let data, sealed: string | undefined
        if (method === 'connect') {
          // Two HTTP tabs can restore concurrently without the browser Web Locks API.
          // Reuse an already-restored session only for the exact same remembered login.
          const active = session.config.connection()
          const resume = existing && restored && active.remember && args[0].remember && active.baseUrl === normalizeBaseUrl(args[0].baseUrl)
            && active.username === args[0].username && active.password === args[0].password
            && JSON.stringify(active.selectedRepositories) === JSON.stringify(args[0].selectedRepositories)
          const login = await methods.connect(resume ? undefined : args[0])
          session.scopes = Object.fromEntries(login.repositories.filter(repo => login.config.selectedRepositories?.includes(repo.full_name))
            .map(repo => [repo.full_name, changeScope(login.config.baseUrl, login.user.id, repo.id)]))
          if (!existing) {
            const token = randomBytes(32).toString('hex')
            sessions.set(token, session); cookie(cookieName, token)
            if (login.config.remember && rememberWithoutWebCrypto === true && !sealedPassword) {
              const remembered = rememberPassword(origin, session.config.connection())
              cookie(keyName, remembered.key)
              sealed = remembered.sealed
            } else if (!login.config.remember || !sealedPassword) cookie(keyName, '')
          }
          data = login
        } else {
          const handler = methods[method as keyof typeof methods] as (...args: unknown[]) => unknown
          // JSON encodes omitted optional array arguments as null (IPC preserves undefined).
          const values = args.map((value: unknown) => value ?? undefined)
          if (method === 'selectRepository') values[3] = view
          if (method === 'refresh') values[4] = view
          data = await handler(...values)
        }
        if (method === 'logout' && id) { remove(id); cookie(cookieName, ''); cookie(keyName, '') }
        response.end(JSON.stringify({ ok: true, data, sealedPassword: sealed, scopes: method === 'connect' ? session.scopes : undefined, updates: session.changes.updates(revisions || {}) }))
      } catch (error) {
        if (response.headersSent || response.destroyed) { response.destroy(); return }
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.statusCode = error instanceof ApiError ? error.status || 400 : 500
        response.end(JSON.stringify({ ok: false, error: error instanceof ApiError ? { code: error.code, message: error.message, status: error.status } : { code: 'INTERNAL', message: '操作未完成，请检查配置后重试。' } }))
      } finally { if (session) { session.active--; session.lastUse = Date.now() } }
    }
  }
}
