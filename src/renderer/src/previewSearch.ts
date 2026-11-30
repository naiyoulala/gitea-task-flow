export interface SheetMatch { kind: 'cell'; sheet: string; row: number; column: number }
export type PreviewMatch = SheetMatch
  | { kind: 'page'; page: number; excerpt: string }
  | { kind: 'word'; anchor: string }
  | { kind: 'text'; range: () => Range }
  | { kind: 'diagram'; image: HTMLImageElement }

export interface SearchResults { length: number; at(index: number): PreviewMatch | undefined }

const yieldToInput = () => new Promise<void>(resolve => setTimeout(resolve, 0))

// Index every 256th occurrence. Even a one-letter search in a large file only
// needs a small offset table and one DOM range for the currently selected hit.
async function textMatches(nodes: Text[], pattern: RegExp, current: () => boolean): Promise<SearchResults> {
  const ends: number[] = []
  let length = 0
  const text = nodes.map(node => {
    length += node.length
    ends.push(length)
    return node.data
  }).join('')
  const checkpoints: number[] = []
  const stride = 256
  let count = 0
  for (const match of text.matchAll(pattern)) {
    if (count % stride === 0) checkpoints.push(match.index!)
    if (++count % 65536 === 0) {
      await yieldToInput()
      if (!current()) return []
    }
  }
  function nodeAt(offset: number) {
    let lo = 0, hi = ends.length - 1
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (ends[mid] <= offset) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return { length: count, at(index) {
    const cursor = new RegExp(pattern)
    cursor.lastIndex = checkpoints[Math.floor(index / stride)]
    let match = cursor.exec(text)!
    for (let i = 0; i < index % stride; i++) match = cursor.exec(text)!
    const start = match.index, end = start + match[0].length
    const first = nodeAt(start), last = nodeAt(end - 1)
    return { kind: 'text', range: () => {
      const range = document.createRange()
      range.setStart(nodes[first], start - (ends[first - 1] || 0))
      range.setEnd(nodes[last], end - (ends[last - 1] || 0))
      return range
    } }
  } }
}

export async function searchRenderedText(root: HTMLElement, query: string, current: () => boolean): Promise<SearchResults> {
  const groups: { start: number; results: SearchResults }[] = []
  let length = 0
  function append(results: SearchResults) {
    if (results.length) groups.push({ start: length, results })
    length += results.length
  }
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node instanceof Element && node.matches('[hidden],style,script,button')) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    }
  })
  let block: Element | null = null, nodes: Text[] = []
  async function flush() {
    if (nodes.length) append(await textMatches(nodes, pattern, current))
    nodes = []
  }
  let visited = 0
  while (walker.nextNode()) {
    if (++visited % 4096 === 0) await yieldToInput()
    if (!current()) return []
    const node = walker.currentNode
    if (node instanceof Text) {
      const parent = node.parentElement?.closest('p,li,td,th,pre,h1,h2,h3,h4,h5,h6,blockquote,figure') ?? null
      if (parent !== block) { await flush(); block = parent }
      nodes.push(node)
    } else if (node instanceof HTMLBRElement) await flush()
    else if (node instanceof HTMLImageElement && node.closest('.code-diagram') && node.src.startsWith('data:image/svg+xml;charset=utf-8,')) {
      await flush()
      const svg = new DOMParser().parseFromString(decodeURIComponent(node.src.slice(node.src.indexOf(',') + 1)), 'image/svg+xml')
      if (Array.from(svg.querySelectorAll('text')).some(label => label.textContent?.toLowerCase().includes(query.toLowerCase()))) {
        append([{ kind: 'diagram' as const, image: node }])
      }
    }
  }
  await flush()
  return { length, at(index) {
    if (index < 0 || index >= length) return
    let lo = 0, hi = groups.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (groups[mid].start > index) hi = mid - 1
      else lo = mid
    }
    return groups[lo].results.at(index - groups[lo].start)
  } }
}

export function revealTextRange(range: Range, viewport: HTMLElement) {
  const element = range.startContainer.parentElement
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  // A single code block may be much larger than the viewport in both directions.
  for (let host = element; host && viewport.contains(host); host = host.parentElement) {
    const overflow = getComputedStyle(host)
    const rect = range.getClientRects()[0]
    if (!rect) return
    const bounds = host.getBoundingClientRect()
    if (/auto|scroll/.test(overflow.overflowY) && (rect.top < bounds.top || rect.bottom > bounds.bottom))
      host.scrollTop += rect.top - bounds.top - host.clientHeight / 2
    if (/auto|scroll/.test(overflow.overflowX) && (rect.left < bounds.left || rect.right > bounds.right))
      host.scrollLeft += rect.left - bounds.left - host.clientWidth / 2
  }
}
