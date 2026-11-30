declare module 'pptx-browser' {
  export class PptxRenderer {
    slideCount: number
    load(bytes: ArrayBuffer): Promise<void>
    renderSlide(index: number, canvas: HTMLCanvasElement, width?: number): Promise<void>
    destroy(): void
  }
}
