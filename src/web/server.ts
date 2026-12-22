import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWebApi } from './http-api'

const siteRoot = resolve(dirname(fileURLToPath(import.meta.url)), 'public')
const port = Number(process.env.PORT || 18000)
const host = process.env.HOST || '0.0.0.0'
const publicOrigin = process.env.TASKFLOW_PUBLIC_ORIGIN ? new URL(process.env.TASKFLOW_PUBLIC_ORIGIN).origin : undefined
const allowedUrls = (process.env.TASKFLOW_GITEA_URLS || 'http://10.52.41.10:3000').split(',').map(url => url.trim()).filter(Boolean)
const api = createWebApi({ publicOrigin, allowedUrls })
const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' }
mime['.mjs'] = mime['.js']
mime['.mp3'] = 'audio/mpeg'
const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'same-origin')
  try {
    const pathname = decodeURIComponent(new URL(request.url || '/', 'http://localhost').pathname)
    if (pathname === '/__taskflow') { await api.handle(request, response); return }
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405).end(); return }
    const file = resolve(siteRoot, '.' + (pathname === '/' ? '/index.html' : pathname))
    if (!file.startsWith(siteRoot + sep) || !(await stat(file)).isFile()) { response.writeHead(404).end(); return }
    response.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream')
    response.setHeader('Cache-Control', pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    if (request.method === 'HEAD') response.end()
    else createReadStream(file).on('error', () => response.destroy()).pipe(response)
  } catch { response.writeHead(404).end() }
})
server.once('close', () => api.close())
server.listen(port, host, () => console.log(`Gitea 工作管理 Web 已启动，监听 ${host}:${port}`))
