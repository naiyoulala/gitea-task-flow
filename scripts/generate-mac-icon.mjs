import { readFile, writeFile, mkdir } from 'node:fs/promises'

// ICNS ic08 stores a 256px PNG. Reuse the existing application logo.
const png = await readFile(new URL('../src/renderer/public/icon.png', import.meta.url))
if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256) throw new Error('Expected a 256px app icon')
const header = Buffer.alloc(16)
header.write('icns', 0)
header.writeUInt32BE(png.length + 16, 4)
header.write('ic08', 8)
header.writeUInt32BE(png.length + 8, 12)
await mkdir(new URL('../build/', import.meta.url), { recursive: true })
await writeFile(new URL('../build/icon.icns', import.meta.url), Buffer.concat([header, png]))
