import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Render the existing vector logo at native Windows icon sizes, without new dependencies.
const svg = await readFile(resolve('src/renderer/public/icon.svg'), 'utf8')
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  const frames = []
  for (const size of sizes) {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:100vw;height:100vh}</style>${svg}`)
    frames.push(await page.screenshot({ type: 'png', omitBackground: true }))
  }
  const header = Buffer.alloc(6 + 16 * frames.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)
  let offset = header.length
  frames.forEach((png, index) => {
    const entry = 6 + 16 * index
    header[entry] = header[entry + 1] = sizes[index] === 256 ? 0 : sizes[index]
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(png.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += png.length
  })
  await mkdir(resolve('build'), { recursive: true })
  await writeFile(resolve('build/icon.ico'), Buffer.concat([header, ...frames]))
  await writeFile(resolve('src/renderer/public/icon.png'), frames.at(-1))
  console.log(`Generated icon.png and icon.ico (${sizes.join(', ')} px) from icon.svg`)
} finally { await browser.close() }
