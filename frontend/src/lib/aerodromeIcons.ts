// Aerodrome icons (24×24 units), chart style: a dark rim for contrast on any base map, then a
// sky-blue disc with a white runway (airport), a ring with a runway (airfield), an H (heliport),
// or grey with a cross (closed).
export const AERODROME_KINDS = ['airport', 'airfield', 'heliport', 'closed'] as const
export type AerodromeKind = (typeof AERODROME_KINDS)[number]

const OUTLINE = '#0b0f14'
const BLUE = '#38bdf8'
const GREY = '#9ca3af'
const WHITE = '#ffffff'

function disc(g: CanvasRenderingContext2D, r: number, colour: string) {
  g.fillStyle = colour
  g.beginPath(); g.arc(12, 12, r, 0, Math.PI * 2); g.fill()
}

function bar(g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, colour: string, w: number) {
  g.strokeStyle = colour; g.lineWidth = w
  g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke()
}

export function drawAerodrome(g: CanvasRenderingContext2D, kind: AerodromeKind, size: number): void {
  g.save()
  g.scale(size / 24, size / 24)
  g.lineCap = 'round'
  disc(g, 10, OUTLINE)
  disc(g, 8.4, kind === 'closed' ? GREY : BLUE)
  switch (kind) {
    case 'airport':
      bar(g, 10.3, 17.5, 13.7, 6.5, WHITE, 3) // runway, near-vertical (a diagonal reads as a 'no' sign)
      break
    case 'airfield':
      disc(g, 6.2, WHITE)
      bar(g, 11.4, 15.8, 12.6, 8.2, BLUE, 3.2)
      break
    case 'heliport':
      g.fillStyle = WHITE
      g.font = 'bold 12px system-ui, sans-serif'
      g.textAlign = 'center'; g.textBaseline = 'middle'
      g.fillText('H', 12, 12.8)
      break
    case 'closed':
      bar(g, 8, 8, 16, 16, WHITE, 2.4)
      bar(g, 16, 8, 8, 16, WHITE, 2.4)
      break
  }
  g.restore()
}

/** Map image for MapLibre's addImage (null where canvas is unavailable). */
export function aerodromeImage(kind: AerodromeKind, size: number): ImageData | null {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')
  if (!g) return null
  drawAerodrome(g, kind, size)
  return g.getImageData(0, 0, size, size)
}
