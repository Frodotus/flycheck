// Obstacle type icons (24×24 units) for the map, drawn like the drone: a dark halo pass for
// contrast on any base map, then the colour pass.
export const OBSTACLE_KINDS = ['turbine', 'mast', 'chimney', 'crane', 'other'] as const
export type ObstacleKind = (typeof OBSTACLE_KINDS)[number]

const OUTLINE = '#0b0f14'

type Path = (g: CanvasRenderingContext2D) => void
const line = (g: CanvasRenderingContext2D, pts: number[]) => {
  g.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1])
}

/** Stroked shapes per kind; `fill` paths are filled as well (solid bodies). */
const SHAPES: Record<ObstacleKind, { stroke: Path; fill?: Path }> = {
  turbine: {
    stroke: (g) => {
      line(g, [12, 10, 12, 23])
      for (const a of [-90, 30, 150]) {
        const r = (a * Math.PI) / 180
        line(g, [12, 10, 12 + 9 * Math.cos(r), 10 + 9 * Math.sin(r)])
      }
    },
  },
  mast: {
    stroke: (g) => {
      line(g, [7, 23, 12, 2, 17, 23])
      line(g, [9.2, 14, 14.8, 14]); line(g, [8.2, 18.5, 15.8, 18.5]); line(g, [10.3, 9.5, 13.7, 9.5])
    },
  },
  chimney: {
    stroke: (g) => { line(g, [9.5, 3, 14.5, 3, 16, 23, 8, 23]); g.closePath() },
    fill: (g) => { line(g, [9.5, 3, 14.5, 3, 16, 23, 8, 23]); g.closePath() },
  },
  crane: {
    stroke: (g) => {
      line(g, [8, 23, 8, 4]); line(g, [3, 6, 21, 6]); line(g, [18, 6, 18, 13]); line(g, [5, 23, 11, 23])
    },
  },
  other: {
    stroke: (g) => { line(g, [6, 23, 6, 10, 12, 4, 18, 10, 18, 23]); g.closePath() },
    fill: (g) => { line(g, [6, 23, 6, 10, 12, 4, 18, 10, 18, 23]); g.closePath() },
  },
}

export function drawObstacle(g: CanvasRenderingContext2D, kind: ObstacleKind, size: number, colour: string): void {
  const s = SHAPES[kind]
  g.save()
  g.scale(size / 24, size / 24)
  g.lineCap = 'round'; g.lineJoin = 'round'
  for (const [c, w] of [[OUTLINE, 4.6], [colour, 2.2]] as const) {
    g.strokeStyle = c; g.lineWidth = w
    g.beginPath(); s.stroke(g); g.stroke()
    if (s.fill) { g.fillStyle = c; g.beginPath(); s.fill(g); g.fill() }
  }
  g.restore()
}

/** Map image for MapLibre's addImage (null where canvas is unavailable). */
export function obstacleImage(kind: ObstacleKind, size: number, colour: string): ImageData | null {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')
  if (!g) return null
  drawObstacle(g, kind, size, colour)
  return g.getImageData(0, 0, size, size)
}

/** Image id: `obstacle-<kind>` or `obstacle-<kind>-lit`. */
export const obstacleImageId = (kind: ObstacleKind, lit: boolean) => `obstacle-${kind}${lit ? '-lit' : ''}`
