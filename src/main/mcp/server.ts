import { createServer, type Server } from 'node:http'
import { networkInterfaces } from 'node:os'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { ApiError } from '../api'
import type { Operations } from '../operations'
import type { McpStatus } from '../../shared/types'
import { McpAccess, type KeyProtection } from './access'
import { TransferFiles } from './files'
import { Toolbox, type ToolEnvironment } from './tools'
import { registerQueries } from './queries'
import { registerIssues } from './issues'
import { registerCatalog } from './catalog'
import { registerAttachments } from './attachments'

const defaultPort = 61133
function validPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}
function interfaces(zeroLoopback: boolean) {
  const lan = Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries || []).filter(ip => ip.family === 'IPv4' && !ip.internal).map(ip => ({ name, address: ip.address })))
  const loopbacks = zeroLoopback ? ['127.0.0.1', '127.0.0.0'] : ['127.0.0.1']
  return [...loopbacks.map(address => ({ name: '本机回环', address })), ...lan]
}
function supportsZeroLoopback() {
  return new Promise<boolean>(resolve => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.listen(0, '127.0.0.0', () => probe.close(() => resolve(true)))
  })
}
export class DesktopMcp {
  private server?: Server
  private address = ''
  private port = defaultPort
  private error?: string
  private binding = Promise.resolve()
  private closed = false
  private zeroLoopback = false
  private files = new TransferFiles()
  readonly access: McpAccess
  constructor(directory: string, private backend: Operations, private notify: ToolEnvironment['notify'], private render: ToolEnvironment['render'], protection?: KeyProtection) {
    this.access = new McpAccess(directory, () => backend.identity(), () => this.files.clear(), protection)
  }
  status(): McpStatus {
    const current = this.backend.identity()
    return { address: this.address, port: this.port, endpoint: this.server?.listening ? 'http://' + this.address + ':' + this.port + '/mcp' : undefined, error: this.error,
      interfaces: interfaces(this.zeroLoopback), login: current?.user.login, repos: (this.access.authorized() ?? current)?.repositories.map(r => r.full_name) || [], hasKey: !!this.access.authorized() }
  }
  async start() {
    this.zeroLoopback = await supportsZeroLoopback()
    try { await this.access.load() } catch (err) { this.error = (err as Error).message; return }
    await this.listen()
  }
  async listen(address?: string, port?: number) {
    const bind = this.binding.then(async () => {
      if (this.closed) return
      const available = interfaces(this.zeroLoopback)
      if (address && !available.some(item => item.address === address)) throw new ApiError('VALIDATION', '请选择当前电脑可用的监听地址。')
      const wanted = address ?? this.access.address
      if (port !== undefined && !validPort(port)) throw new ApiError('VALIDATION', '监听端口必须是 1 至 65535 之间的整数。')
      const listenAddress = available.find(item => item.address === wanted)?.address ?? '127.0.0.1'
      const listenPort = port ?? (validPort(this.access.port) ? this.access.port : defaultPort)
      if (address || port !== undefined) await this.access.setListener(listenAddress, listenPort)
      if (this.closed) return
      this.stopListener()
      this.address = listenAddress
      this.port = listenPort
      this.error = undefined
      const host = this.address + ':' + this.port
      const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        function reject(status: number) { res.writeHead(status); res.end() }
        if (req.url !== '/mcp') return reject(404)
        if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host)) return reject(403)
        const lease = this.access.authenticate(req.headers.authorization)
        if (!lease) { res.setHeader('WWW-Authenticate', 'Bearer realm="Gitea Task Flow"'); return reject(401) }
        const disconnected = new AbortController()
        res.once('close', () => disconnected.abort())
        const signal = AbortSignal.any([lease.signal, disconnected.signal])
        try {
          const handler = createMcpHandler(() => {
            const box = new Toolbox({ ...lease, signal, backend: this.backend, files: this.files, notify: this.notify, render: this.render })
            registerQueries(box); registerIssues(box); registerAttachments(box); registerCatalog(box)
            return box.server
          })
          await toNodeHandler(handler)(req, res)
        } catch { if (!res.headersSent) reject(500); else res.end() }
      })
      this.server = server
      server.on('error', (error: NodeJS.ErrnoException) => {
        this.error = error.code === 'EADDRINUSE' ? `端口 ${listenPort} 已被占用。` : '监听失败：' + (error.code || '网络错误')
      })
      await new Promise<void>(resolve => {
        server.once('error', () => resolve())
        server.listen(listenPort, listenAddress, () => resolve())
      })
    })
    this.binding = bind.catch(() => {})
    await bind
    return this.status()
  }
  private stopListener() {
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
  }
  close() {
    this.closed = true
    this.stopListener()
    this.access.invalidate()
    this.files.close()
  }
}
