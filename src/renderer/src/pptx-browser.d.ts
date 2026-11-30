declare module 'pptx-browser' {
  export class PptxRenderer {
    slideCount: number
    load(bytes: ArrayBuffer): Promise<void>
    extractText(index: number): Promise<string>
    renderSlide(index: number, canvas: HTMLCanvasElement, width?: number): Promise<void>
    destroy(): void
  }
}
