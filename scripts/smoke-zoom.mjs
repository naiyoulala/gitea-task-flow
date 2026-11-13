import { createServer } from 'vite'
import { chromium, _electron as electron } from 'playwright'
import electronPath from 'electron'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

// Isolated profiles; never connects to Gitea or changes business data.
await mkdir('test-results', { recursive: true })
const server = await createServer({ configFile: resolve('vite.web.config.ts'), server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
await server.listen()
let browser, desktop
const userData = await mkdtemp(join(resolve('test-results'), 'zoom-desktop-'))
const env = { ...process.env, TASKFLOW_USER_DATA: userData, TASKFLOW_TEST_HIDE: '1' }
delete env.ELECTRON_RUN_AS_NODE
const launch = () => electron.launch({ executablePath: electronPath, args: ['.'], env })
async function openSettings(page) {
  await page.getByRole('button', { name: '连接 Gitea 仓库', exact: true }).click()
  assert.equal(await page.locator('.display-settings').count(), 0)
  assert.equal(await page.locator('.about-section').count(), 0)
  // Simulate an authenticated UI state without connecting to any repository.
  await page.evaluate(() => {
    const store = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('workspace')
    store.user = { id: 1, login: 'zoom-test', full_name: '测试用户' }
  })
  await page.getByRole('combobox', { name: '界面缩放', exact: true }).waitFor()
  assert.equal(await page.locator('.about-section').count(), 1)
}
async function choose(page, value) {
  await page.locator('.display-settings .el-select').click()
  await page.getByRole('option', { name: value === 100 ? '100%（默认）' : `${value}%`, exact: true }).click()
  await page.waitForFunction(value => localStorage.getItem('gitea-task-flow.zoom') === String(value), value)
}
async function checkSettingsFit(page) {
  await page.getByRole('button', { name: '完成', exact: true }).click({ trial: true })
  const layout = await page.locator('.el-dialog').evaluate(element => {
    const rect = element.getBoundingClientRect(), content = element.querySelector('.settings-content')
    return { left: rect.left, right: rect.right, bottom: rect.bottom, width: innerWidth, height: innerHeight, overflow: content.scrollWidth > content.clientWidth }
  })
  assert.ok(layout.left >= 0 && layout.right <= layout.width + 1 && layout.bottom <= layout.height + 1, JSON.stringify(layout))
  assert.equal(layout.overflow, false, JSON.stringify(layout))
}
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1297, height: 871 } })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`)
  await openSettings(page)
  assert.match(await page.locator('.display-settings').innerText(), /100%/)
  for (const value of [50, 75, 125, 150]) {
    await choose(page, value)
    const sizes = await page.evaluate(() => ({ zoom: Number(document.documentElement.style.zoom), height: document.querySelector('.app-shell').getBoundingClientRect().height, viewport: innerHeight }))
    assert.equal(sizes.zoom, value / 100)
    assert.ok(Math.abs(sizes.height - sizes.viewport) < 2, JSON.stringify(sizes))
    await checkSettingsFit(page)
  }
  await page.reload()
  await openSettings(page)
  assert.match(await page.locator('.display-settings').innerText(), /150%/)
  await choose(page, 50)
  await page.reload()
  await openSettings(page)
  assert.match(await page.locator('.display-settings').innerText(), /50%/)
  assert.equal(await page.evaluate(() => Number(document.documentElement.style.zoom)), 0.5)
  await checkSettingsFit(page)
  await page.screenshot({ path: 'test-results/zoom-settings-50.png' })
  await choose(page, 100)
  await page.screenshot({ path: 'test-results/zoom-settings.png', fullPage: true })
  await page.evaluate(() => localStorage.setItem('gitea-task-flow.zoom', 'invalid'))
  await page.reload()
  await openSettings(page)
  assert.match(await page.locator('.display-settings').innerText(), /100%/)
  if (process.argv.includes('--web-only')) {
    console.log('Web checks passed: login hides zoom/About, authenticated settings shows both, zoom persists.')
    process.exitCode = 0
  } else {
  desktop = await launch()
  let window = await desktop.firstWindow()
  await openSettings(window)
  for (const value of [50, 75, 125, 150]) {
    await choose(window, value)
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), value / 100)
    await checkSettingsFit(window)
  }
  assert.equal((await window.evaluate(() => window.taskflow.setZoom(999))).ok, false)
  await desktop.close(); desktop = undefined
  desktop = await launch()
  window = await desktop.firstWindow()
  await openSettings(window)
  assert.match(await window.locator('.display-settings').innerText(), /150%/)
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), 1.5)
  await choose(window, 100)
  console.log('Zoom checks passed: Web + Electron, immediate scaling, viewport fit, invalid values, persisted restart and reset.')
  }
} finally {
  await desktop?.close()
  await browser?.close()
  await server.close()
}
