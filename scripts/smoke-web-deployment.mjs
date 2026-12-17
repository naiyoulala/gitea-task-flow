import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer, request as forward } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright'

const password = randomBytes(20).toString('hex')
const repos = ['alice', 'bob'].map((login, index) => ({
  id: index + 1, owner: { id: index + 1, login }, full_name: login + '/work', name: 'work', has_issues: true
}))
const mock = createServer(async (request, response) => {
  const [login, secret] = Buffer.from((request.headers.authorization || '').slice(6), 'base64').toString().split(':')
  const repo = repos.find(item => item.full_name === login + '/work')
  if (!repo || secret !== password) { response.writeHead(401).end(); return }
  const path = new URL(request.url, 'http://localhost').pathname
  const user = { id: repo.id, login }
  let data
  if (path === '/api/v1/user') {
    await new Promise(resolve => setTimeout(resolve, 150))
    data = user
  }
  else if (path === '/api/v1/user/repos') data = [repo]
  else if (path === '/api/v1/repos/' + repo.full_name) data = repo
  else if (path.startsWith('/api/v1/repos/' + repo.full_name + '/')) data = []
  else { response.writeHead(403).end(); return }
  response.writeHead(200, { 'Content-Type': 'application/json', 'X-Total-Count': String(Array.isArray(data) ? data.length : 1) }).end(JSON.stringify(data))
})
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const close = server => new Promise(resolve => server.close(resolve))
await listen(mock)
const gitea = `http://127.0.0.1:${mock.address().port}`
const reservation = createServer()
await listen(reservation)
const port = reservation.address().port
await close(reservation)
const plainHttp = process.argv.includes('--http')
const tls = process.argv.includes('--https')
let proxy
if (tls) {
  proxy = createHttpsServer({
    cert: await readFile(process.env.TASKFLOW_TEST_CERT),
    key: await readFile(process.env.TASKFLOW_TEST_KEY)
  }, (request, response) => {
    const upstream = forward({ hostname: '127.0.0.1', port, path: request.url, method: request.method, headers: request.headers }, result => {
      response.writeHead(result.statusCode, result.headers)
      result.pipe(response)
    })
    upstream.on('error', () => response.writeHead(502).end())
    request.pipe(upstream)
  })
  await listen(proxy)
}
const origin = tls ? `https://localhost:${proxy.address().port}` : `http://${plainHttp ? 'work.test' : '127.0.0.1'}:${port}`
let server, browser, persistent
async function start() {
  server = spawn(process.execPath, ['out/web/server.mjs'], { windowsHide: true, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), TASKFLOW_PUBLIC_ORIGIN: origin, TASKFLOW_GITEA_URLS: gitea }, stdio: ['ignore', 'pipe', 'inherit'] })
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('Web 服务提前退出') })])
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return
  const exited = once(server, 'exit')
  server.kill()
  await exited
}
async function open(context) {
  const page = await context.newPage()
  page.on('pageerror', error => console.error(error.message))
  await page.goto(origin)
  await page.waitForFunction(() => !!window.taskflow)
  return page
}
async function login(page, account, remember) {
  const result = await page.evaluate(input => window.taskflow.connect(input), { baseUrl: gitea, username: account, password, remember, repository: account + '/work' })
  assert.equal(result.ok, true)
  assert.equal(result.data.warning, undefined)
  assert.equal(result.data.config.remember, remember)
  const selected = await page.evaluate(repo => window.taskflow.selectRepository(repo), account + '/work')
  assert.equal(selected.ok, true, selected.error?.message)
  return selected.data.context
}
try {
  await start()
  const launchOptions = { channel: 'msedge', headless: true, args: plainHttp ? ['--host-resolver-rules=MAP work.test 127.0.0.1', '--no-proxy-server'] : [] }
  browser = await chromium.launch(launchOptions)
  const a = await browser.newContext({ ignoreHTTPSErrors: tls }), b = await browser.newContext({ ignoreHTTPSErrors: tls })
  const alice = await open(a), bob = await open(b)
  assert.equal(await alice.evaluate(() => !!crypto.subtle), !plainHttp)
  await Promise.all([alice, bob].map(page => page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()))
  const [aliceRepo, bobRepo] = await Promise.all([login(alice, 'alice', true), login(bob, 'bob', false)])
  assert.notEqual(aliceRepo.generation, bobRepo.generation)
  if (tls) assert.ok((await a.cookies()).some(cookie => cookie.name.startsWith('taskflow-session-') && cookie.secure && cookie.httpOnly))
  const read = (page, context) => page.evaluate(context => window.taskflow.refresh(context), context)
  assert.equal((await read(bob, aliceRepo)).ok, false)
  assert.equal((await read(alice, bobRepo)).ok, false)
  assert.equal((await read(alice, aliceRepo)).data.repository.full_name, 'alice/work')
  await bob.reload()
  await bob.getByText('bob', { exact: true }).first().waitFor()
  assert.equal((await read(bob, bobRepo)).ok, true)
  const secondTab = await open(a)
  await secondTab.getByText('alice', { exact: true }).first().waitFor()
  assert.ok((await Promise.all([read(alice, aliceRepo), read(secondTab, aliceRepo)])).every(result => result.ok))
  assert.equal((await read(alice, aliceRepo)).ok, true)
  // A browser restart discards session cookies but retains durable cookies and IndexedDB.
  await stop()
  const sessionCookies = { name: /^taskflow-session-/ }
  await Promise.all([a.clearCookies(sessionCookies), b.clearCookies(sessionCookies)])
  if (plainHttp) {
    assert.ok((await a.cookies()).some(cookie => cookie.name.startsWith('taskflow-remember-') && cookie.httpOnly && cookie.expires > Date.now() / 1000))
    assert.equal((await b.cookies()).length, 0)
  }
  await start()
  await Promise.all([alice.reload(), secondTab.reload(), bob.reload()])
  await alice.getByText('alice', { exact: true }).first().waitFor()
  await secondTab.getByText('alice', { exact: true }).first().waitFor()
  await bob.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  for (const tab of [alice, secondTab]) {
    await tab.waitForFunction(() => document.querySelector('.tree-panel') && !document.querySelector('.tree-panel .el-loading-mask'))
    const refreshed = await tab.evaluate(async () => {
      const store = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('workspace')
      return window.taskflow.refresh(JSON.parse(JSON.stringify(store.context)))
    })
    assert.equal(refreshed.ok, true, '重启后两个标签页均应能继续刷新原仓库')
  }
  const publicConfig = page => page.evaluate(async () => (await window.taskflow.config()).data)
  const bobConfig = await publicConfig(bob)
  assert.equal(bobConfig.username, 'bob')
  assert.equal(bobConfig.repository, 'bob/work')
  assert.equal(bobConfig.hasPassword, false)
  assert.equal((await publicConfig(alice)).remember, true)
  assert.equal((await read(alice, aliceRepo)).ok, false)
  const bobAgain = await login(bob, 'bob', false)
  await alice.getByRole('button', { name: '连接设置' }).click()
  await alice.getByRole('button', { name: '退出登录' }).click()
  await alice.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  await secondTab.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  assert.equal((await publicConfig(alice)).hasPassword, false)
  assert.equal((await publicConfig(alice)).remember, false)
  assert.equal((await a.cookies()).some(cookie => cookie.name.startsWith('taskflow-remember-')), false)
  assert.equal((await read(bob, bobAgain)).data.repository.full_name, 'bob/work')
  // Close the actual browser process, then reopen its saved profile against a fresh server.
  await mkdir('test-results', { recursive: true })
  const profile = await mkdtemp(resolve('test-results/web-restart-'))
  const reopen = () => chromium.launchPersistentContext(profile, { ...launchOptions, ignoreHTTPSErrors: tls })
  persistent = await reopen()
  await login(await open(persistent), 'alice', true)
  await persistent.close()
  persistent = undefined
  await stop()
  await start()
  persistent = await reopen()
  const restored = await open(persistent)
  await restored.getByText('alice', { exact: true }).first().waitFor()
  assert.equal((await publicConfig(restored)).repository, 'alice/work')
  await restored.getByRole('button', { name: '连接设置' }).click()
  await restored.getByRole('button', { name: '退出登录' }).click()
  await restored.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  console.log('Production Web passed: two browser profiles, independent repositories, reload, multiple tabs, restart, remembered login, session-only login and logout isolation.')
} finally {
  await persistent?.close()
  await browser?.close()
  await stop()
  if (proxy) await close(proxy)
  await close(mock)
}
