const aliases: Record<string, string> = {
  jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', tsx: 'typescript', cts: 'typescript', mts: 'typescript',
  vue: 'xml', svelte: 'xml', astro: 'xml', htm: 'xml', svg: 'xml', xsl: 'xml', jsonc: 'json', jsonl: 'json',
  pyi: 'python', pyw: 'python', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  cmd: 'dos', kts: 'kotlin', h: 'c', hxx: 'cpp', mm: 'objectivec', m: 'objectivec', mdx: 'markdown',
  mk: 'makefile', gnumakefile: 'makefile', containerfile: 'dockerfile', gemfile: 'ruby', rakefile: 'ruby',
  jenkinsfile: 'groovy', env: 'ini', cfg: 'ini', bashrc: 'bash', zshrc: 'bash', txt: 'plaintext', log: 'plaintext'
}

export function fileLanguage(name: string): string {
  const lower = name.toLowerCase()
  if (/^(dockerfile|containerfile)(\.|$)/.test(lower)) return 'dockerfile'
  if (/^\.env(\.|$)/.test(lower)) return 'ini'
  return lower.split('.').pop() || lower
}

export function isDiagram(language: string, source: string): boolean {
  if (language === 'mermaid' || language === 'mmd') return true
  if (language && !['txt', 'text', 'plaintext'].includes(language)) return false
  const first = source.trimStart().replace(/^(?:%%[^\n]*\n\s*)+/, '')
  return /^(?:sequenceDiagram|flowchart|graph\s+(?:TD|TB|LR|RL|BT)|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|mindmap|timeline|gitGraph|quadrantChart|requirementDiagram|C4Context|xychart(?:-beta)?|sankey-beta)\b/.test(first)
}

export async function highlightCode(element: HTMLElement, source: string, language: string, current: () => boolean) {
  const { default: hljs } = await import('highlight.js')
  if (!current()) return
  let grammar = Object.hasOwn(aliases, language) ? aliases[language] : language
  if (!hljs.getLanguage(grammar)) {
    const guess = hljs.highlightAuto(source.slice(0, 4096), ['sql', 'javascript', 'typescript', 'java', 'python', 'cpp', 'csharp', 'go', 'bash', 'json', 'xml', 'yaml', 'css', 'rust'])
    grammar = guess.language || 'plaintext'
  }
  if (grammar === 'plaintext') return
  // Keep the UI responsive for large attachments. Split at line boundaries where possible.
  const fragment = document.createDocumentFragment()
  for (let start = 0; start < source.length;) {
    let end = Math.min(start + 65536, source.length)
    if (end < source.length) {
      const newline = source.slice(start, end).lastIndexOf('\n')
      if (newline >= 0) end = start + newline + 1
    }
    const part = document.createElement('template')
    part.innerHTML = hljs.highlight(source.slice(start, end), { language: grammar, ignoreIllegals: true }).value
    fragment.append(part.content)
    start = end
    if (start < source.length) {
      await new Promise(resolve => setTimeout(resolve, 0))
      if (!current()) return
    }
  }
  element.replaceChildren(fragment)
}

let diagramQueue = Promise.resolve()
let diagramId = 0
export function renderDiagram(source: string, theme: 'light' | 'dark', current: () => boolean) {
  const result = diagramQueue.then(async () => {
    if (!current()) return
    const { default: mermaid } = await import('mermaid')
    if (!current()) return
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, htmlLabels: false,
      theme: theme === 'dark' ? 'dark' : 'default', secure: Object.keys(mermaid.mermaidAPI.getSiteConfig())
    })
    const layout = document.createElement('div')
    layout.inert = true
    layout.style.cssText = 'position:fixed;left:-100000px;top:0;width:100vw;visibility:hidden'
    document.body.append(layout)
    let svg: string
    try { ({ svg } = await mermaid.render('taskflow-diagram-' + ++diagramId, source, layout)) }
    finally { layout.remove() }
    if (!current()) return
    // Display a static image so diagram links, events and styles stay outside the workspace DOM.
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const root = doc.documentElement
    if (root.localName !== 'svg') throw new Error('图表格式无效')
    const viewBox = root.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number)
    if (viewBox && viewBox[2] > 0 && viewBox[3] > 0) {
      root.setAttribute('width', String(viewBox[2]))
      root.setAttribute('height', String(viewBox[3]))
    }
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root))
  })
  diagramQueue = result.then(() => {}, () => {})
  return result
}
