if (typeof HTMLCanvasElement !== 'undefined') {
  const noop = (): void => undefined
  const stubContext = {
    canvas: null as HTMLCanvasElement | null,
    save: noop,
    restore: noop,
    scale: noop,
    rotate: noop,
    translate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    isPointInPath: () => false,
    isPointInStroke: () => false,
    fillText: noop,
    strokeText: noop,
    measureText: () => ({ width: 0 }),
    drawImage: noop,
    createImageData: (w = 1, h = 1) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4)
    }),
    getImageData: (_x: number, _y: number, w = 1, h = 1) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4)
    }),
    putImageData: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    setLineDash: noop,
    getLineDash: () => []
  }

  const originalGetContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    contextId: string,
    ...args: unknown[]
  ): RenderingContext | null {
    if (contextId === '2d') {
      return { ...stubContext, canvas: this } as unknown as CanvasRenderingContext2D
    }
    return originalGetContext
      ? (originalGetContext as (id: string, ...rest: unknown[]) => RenderingContext | null).call(
          this,
          contextId,
          ...args
        )
      : null
  } as typeof HTMLCanvasElement.prototype.getContext
}
