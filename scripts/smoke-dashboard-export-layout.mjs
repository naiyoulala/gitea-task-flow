import { createServer } from 'vite'
import { chromium } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

// Only synthetic data; check actual JPEG pixels rather than just the on-screen DOM.
const user = { id: 1, login: 'layout', full_name: '布局验证' }
const repo = 'test/layout'
const repository = { id: 1, name: 'layout', full_name: repo, owner: user, has_issues: true }
const config = { baseUrl: 'https://example.test', username: user.login, repository: repo, hasPassword: true }
const snapshot = { repository, projects: [{ id: 1, title: '示例项目' }], milestones: [], labels: [], assignees: [user],
  issues: Array.from({ length: 8 }, (_, index) => ({ id: index + 1, number: index + 1, title: `示例工作 ${index + 1}`, state: 'open', project_id: 1, milestone: null, labels: [], assignees: [user], updated_at: new Date().toISOString() })) }
let vite, browser
try {
  await mkdir('test-results', { recursive: true })
  vite = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage()
  await page.route('**/__taskflow', async route => {
    const { method } = route.request().postDataJSON()
    const data = method === 'config' ? config : method === 'connect' ? { user, config, repositories: [repository] } : { context: { generation: 1, repo }, snapshot }
    await route.fulfill({ json: { ok: true, data } })
  })
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
  await page.getByRole('button', { name: '数据看板', exact: true }).click()
  await page.locator('.dashboard-sync').waitFor()
  const results = []
  for (const width of [675, 1440, 1651]) for (const zoom of [50, 75, 80, 90, 100, 110, 125, 150]) {
    await page.setViewportSize({ width, height: 871 })
    for (const dark of [false, true]) {
      const result = await page.evaluate(async ({ zoom, dark }) => {
        await window.taskflow.setZoom(zoom)
        document.documentElement.classList.toggle('dark', dark)
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const dashboard = document.querySelector('.work-dashboard'), sync = dashboard.querySelector('.dashboard-sync')
        // A unique ink color locates the timestamp in the resulting JPEG, including misplaced text.
        sync.style.color = 'rgb(240, 0, 255)'
        const rootRect = dashboard.getBoundingClientRect(), rect = sync.getBoundingClientRect()
        const { dashboardJpeg } = await import('/src/dashboardImage.ts')
        const dataUrl = await dashboardJpeg(dashboard)
        const image = new Image(); image.src = dataUrl; await image.decode()
        const sx = image.naturalWidth / rootRect.width, sy = image.naturalHeight / rootRect.height
        const expected = { left: (rect.left - rootRect.left) * sx, right: (rect.right - rootRect.left) * sx, top: (rect.top - rootRect.top) * sy, bottom: (rect.bottom - rootRect.top) * sy }
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth; canvas.height = Math.min(image.naturalHeight, Math.ceil(expected.bottom + 200))
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        const ink = { left: canvas.width, right: 0, top: canvas.height, bottom: 0, count: 0 }
        for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4
          if (pixels[i] > 150 && pixels[i + 1] < 100 && pixels[i + 2] > 150) {
            ink.left = Math.min(ink.left, x); ink.right = Math.max(ink.right, x)
            ink.top = Math.min(ink.top, y); ink.bottom = Math.max(ink.bottom, y); ink.count++
          }
        }
        sync.style.removeProperty('color')
        const margin = getComputedStyle(sync).marginLeft
        return { expected, ink, margin }
      }, { zoom, dark })
      assert.ok(result.ink.count > 20, JSON.stringify({ width, zoom, dark, result }))
      const tolerance = 4
      assert.ok(result.ink.left >= result.expected.left - tolerance && result.ink.right <= result.expected.right + tolerance && result.ink.top >= result.expected.top - tolerance && result.ink.bottom <= result.expected.bottom + tolerance, JSON.stringify({ width, zoom, dark, result }))
      results.push({ width, zoom, dark })
    }
  }
  await page.setViewportSize({ width: 1440, height: 871 })
  await page.evaluate(() => window.taskflow.setZoom(90))
  const example = await page.evaluate(async () => (await import('/src/dashboardImage.ts')).dashboardJpeg(document.querySelector('.work-dashboard')))
  await writeFile(resolve('test-results/dashboard-export-aligned.jpg'), Buffer.from(example.split(',')[1], 'base64'))
  console.log(JSON.stringify({ timestampPixelChecks: results.length, widths: [675, 1440, 1651], zooms: [50, 75, 80, 90, 100, 110, 125, 150], themes: ['light', 'dark'] }))
} finally { await browser?.close(); await vite?.close() }
