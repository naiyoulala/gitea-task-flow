// Read-only profiling. Credentials are entered through non-echoing stdin and never saved.
import { createServer } from 'vite'
import { performance } from 'node:perf_hooks'
process.stdin.setRawMode?.(true)
process.stdin.setEncoding('utf8')
console.log('等待只读诊断连接参数（不回显，不保存）')
let connection
try {
  connection = await new Promise((resolve, reject) => {
    let input = ''
    const read = chunk => {
      input += chunk
      if (!/[\r\n]/.test(input)) return
      process.stdin.off('data', read); process.stdin.pause()
      try { resolve(JSON.parse(input.trim())) } catch { reject(new Error('连接参数格式错误')) }
    }
    process.stdin.on('data', read)
  })
} finally { process.stdin.setRawMode?.(false) }
const vite = await createServer({ configFile: false, server: { middlewareMode: true }, logLevel: 'silent' })
try {
  const { GiteaClient } = await vite.ssrLoadModule('/src/main/api.ts')
  const { buildTree } = await vite.ssrLoadModule('/src/shared/tree.ts')
  const records = []
  const fetcher = async (url, options) => {
    if (options?.method !== 'GET') throw new Error('诊断仅允许 GET')
    const start = performance.now()
    const response = await fetch(url, options)
    const body = await response.clone().text()
    let count
    try { const value = JSON.parse(body); if (Array.isArray(value)) count = value.length } catch {}
    const route = new URL(url)
    records.push({ path: route.pathname + route.search, ms: Math.round(performance.now() - start), status: response.status, bytes: Buffer.byteLength(body), count, total: response.headers.get('x-total-count') })
    return response
  }
  const client = new GiteaClient(connection, fetcher)
  const state = process.argv.includes('--open') ? 'open' : 'all'
  for (let run = 1; run <= 2; run++) {
    records.length = 0
    const start = performance.now()
    const snapshot = await client.snapshot(connection.repository, state)
    const loaded = performance.now()
    const tree = buildTree(connection.repository, snapshot.issues, snapshot.projects, snapshot.milestones, { state: 'open', search: '' })
    const treeMs = +(performance.now() - loaded).toFixed(2)
    const groups = new Map()
    for (const record of records) {
      const key = record.path.split('?')[0], group = groups.get(key) || { path: key, requests: 0, totalRequestMs: 0, maxRequestMs: 0, bytes: 0 }
      group.requests++; group.totalRequestMs += record.ms; group.maxRequestMs = Math.max(group.maxRequestMs, record.ms); group.bytes += record.bytes
      groups.set(key, group)
    }
    console.log(JSON.stringify({ run, state, snapshotMs: Math.round(loaded - start), treeMs, issues: snapshot.issues.length, open: tree.reduce((sum, p) => sum + p.count, 0), requests: process.argv.includes('--verbose') ? records : [...groups.values()] }, null, 2))
  }
} catch (error) { console.error(error.code || 'PROFILE_ERROR', error.message); process.exitCode = 1 }
finally { connection.password = ''; await vite.close() }
