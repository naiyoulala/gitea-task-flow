import { dashboardImageSize } from '../../shared/dashboardExport'

// The dashboard contains text and inline SVG icons only. Copy resolved styles so
// the snapshot needs neither external stylesheets nor access to remote resources.
const styleProperties = [
  'display', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
  'background-color', 'color', 'box-shadow', 'opacity', 'overflow',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration', 'white-space', 'word-break', 'overflow-wrap', 'vertical-align',
  'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-items', 'align-self', 'justify-content', 'gap',
  'grid-template-columns', 'grid-column-start', 'grid-row-start', 'column-gap',
  'list-style', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'
]

function cloneDashboard(node: Node): Node | undefined {
  if (node instanceof Element && node.hasAttribute('data-export-ignore')) return
  const clone = node.cloneNode(false)
  if (node instanceof Element && (clone instanceof HTMLElement || clone instanceof SVGElement)) {
    const style = getComputedStyle(node)
    for (const property of styleProperties) clone.style.setProperty(property, style.getPropertyValue(property))
    // Keep intrinsic sizing and flex auto margins instead of freezing their used
    // pixel lengths: fractional zoom can otherwise wrap text in the SVG snapshot.
    const computed = node.computedStyleMap()
    for (const property of ['width', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left']) {
      if (computed.get(property)?.toString() === 'auto') clone.style.setProperty(property, 'auto')
    }
    // A static image should not include focus outlines or interactive attributes.
    clone.removeAttribute('id')
    for (const attribute of [...clone.attributes]) if (attribute.name.startsWith('on')) clone.removeAttribute(attribute.name)
  }
  for (const child of node.childNodes) {
    const copy = cloneDashboard(child)
    if (copy) clone.appendChild(copy)
  }
  return clone
}

export async function dashboardJpeg(element: HTMLElement): Promise<string> {
  await document.fonts.ready
  if (!element.isConnected) throw new Error('看板已关闭，请重新打开后导出。')
  const width = element.offsetWidth, height = element.scrollHeight
  const output = dashboardImageSize(width, height)
  const clone = cloneDashboard(element) as HTMLElement
  clone.style.width = `${width}px`
  clone.style.height = `${height}px`
  clone.style.margin = '0'
  clone.style.zoom = '1'
  const background = getComputedStyle(element).getPropertyValue('--tf-canvas').trim() || '#ffffff'
  clone.style.backgroundColor = background
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(width)); svg.setAttribute('height', String(height))
  const content = document.createElementNS(svg.namespaceURI, 'foreignObject')
  content.setAttribute('width', '100%'); content.setAttribute('height', '100%')
  content.appendChild(clone); svg.appendChild(content)
  const image = new Image()
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
  try { await image.decode() } catch { throw new Error('看板图片生成失败，请重试。') }
  const canvas = document.createElement('canvas')
  canvas.width = output.width; canvas.height = output.height
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建图片，请缩小筛选范围后重试。')
    context.fillStyle = background; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.95)
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('图片过大，无法导出，请缩小筛选范围后重试。')
    return dataUrl
  } finally { canvas.width = 0; canvas.height = 0 }
}
