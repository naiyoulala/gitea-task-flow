import { writeFile } from 'node:fs/promises'

export async function captureElectronWindow(application, path) {
  const png = await application.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].capturePage(undefined, { stayHidden: true })).toPNG())
  await writeFile(path, Buffer.from(png))
}
