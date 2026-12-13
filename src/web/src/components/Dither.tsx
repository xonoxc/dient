import { useEffect, useRef } from "react"

type DitherProps = {
  className?: string
  seed?: number
  pixel?: number
  /** RGB triple, so bands can borrow any terminal slot. */
  color?: string
  /** "band" is the horizontal wave used for strips; "glow" is a radial gradient fading into sparse dither islands. */
  variant?: "band" | "glow"
}

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
]

/**
 * Ordered-dither band drawn at device resolution. The wave is deterministic so
 * the texture does not shimmer between renders; ResizeObserver redraws it on
 * layout changes.
 */
export function Dither({
  className = "",
  seed = 1,
  pixel = 3,
  color = "158, 196, 159",
  variant = "band",
}: DitherProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const context = canvas.getContext("2d")
    if (!context) return

    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect()
      if (width === 0 || height === 0) return

      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)

      const columns = Math.ceil(width / pixel)
      const rows = Math.ceil(height / pixel)

      for (let y = 0; y < rows; y += 1) {
        const ny = y / Math.max(1, rows - 1)

        for (let x = 0; x < columns; x += 1) {
          const nx = x / Math.max(1, columns - 1)
          let value: number
          if (variant === "glow") {
            const dx = (nx - 0.5) * 1.45
            const dy = (ny - 0.38) * 1.45
            value = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)) ** 1.25
          } else {
            const envelope = Math.sin(Math.PI * ny) ** 0.7
            const wave = 0.5 + 0.5 * Math.sin(nx * Math.PI * 2.4 + seed * 1.7)
            value = wave * envelope
          }
          const threshold = (BAYER[y % 4][x % 4] + 0.5) / 16

          if (value > threshold) {
            context.fillStyle = `rgba(${color}, ${(0.12 + value * 0.58).toFixed(3)})`
            context.fillRect(x * pixel, y * pixel, pixel, pixel)
          }
        }
      }
    }

    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [seed, pixel, color, variant])

  return <canvas ref={canvasRef} className={`block h-full w-full ${className}`.trim()} aria-hidden="true" />
}
