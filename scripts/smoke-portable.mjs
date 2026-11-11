import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const output = resolve('test-results')
await mkdir(output, { recursive: true })
const userData = await mkdtemp(join(output, 'portable-session-'))
const env = { ...process.env, TASKFLOW_USER_DATA: userData, TASKFLOW_TEST_HIDE: '1' }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const portServer = createServer()
await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve))
const port = portServer.address().port
await new Promise(resolve => portServer.close(resolve))
let browser, child
try {
  child = spawn(resolve(process.argv[2] || `release/Gitea-Task-Flow-${version}-x64-Portable.exe`), [`--remote-debugging-port=${port}`], { env, windowsHide: true, stdio: 'ignore' })
  let launchError
  child.on('error', error => { launchError = error })
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    if (launchError) throw launchError
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }); break } catch { await new Promise(resolve => setTimeout(resolve, 500)) }
  }
  assert.ok(browser, 'Portable EXE did not start a browser within 60 seconds')
  const context = browser.contexts()[0]
  const page = context.pages()[0] || await context.waitForEvent('page')
  await page.getByRole('button', { name: '连接 Gitea 仓库', exact: true }).waitFor()
  assert.match(page.url(), /^file:.*app\.asar/)
  console.log(JSON.stringify({ portableStartup: true, packaged: true, isolatedUserData: true }))
} finally {
  if (browser) {
    try { await (await browser.newBrowserCDPSession()).send('Browser.close') } catch { /* Process may already have exited. */ }
    await browser.close()
  }
  if (child && child.exitCode === null) {
    await new Promise(resolve => {
      const cleanup = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      cleanup.on('exit', resolve); cleanup.on('error', resolve)
    })
  }
}
