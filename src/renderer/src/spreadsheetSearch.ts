import { utils, type CellObject, type WorkBook } from 'xlsx'
import type { SheetMatch } from './previewSearch'

export function cellText(cell?: CellObject): string {
  return cell ? utils.format_cell(cell) || (cell.f ? '=' + cell.f : '') : ''
}

export async function searchWorkbook(book: WorkBook, query: string, current: () => boolean) {
  const matches: SheetMatch[] = []
  const needle = query.toLowerCase()
  let visited = 0
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name]
    const found: SheetMatch[] = []
    // SheetJS stores populated cells by address. Empty gaps can span millions of cells.
    for (const address in sheet) {
      if (++visited % 4096 === 0) {
        await new Promise(resolve => setTimeout(resolve, 0))
        if (!current()) return []
      }
      if (!/^[A-Z]+[1-9]\d*$/.test(address) || !cellText(sheet[address]).toLowerCase().includes(needle)) continue
      const { r, c } = utils.decode_cell(address)
      found.push({ kind: 'cell', sheet: name, row: r, column: c })
    }
    found.sort((a, b) => a.row - b.row || a.column - b.column)
    for (const cell of found) matches.push(cell)
  }
  return matches
}
