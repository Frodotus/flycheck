// One quadcopter drawing (top view, 24×24 units) shared by the SVG icon and the map image.
export const DRONE_ROTORS = [
  { x: 6, y: 6 }, { x: 18, y: 6 }, { x: 6, y: 18 }, { x: 18, y: 18 },
] as const
export const DRONE_ROTOR_R = 3.6
export const DRONE_BODY = { x: 9, y: 9, size: 6, r: 1.5 } as const
/** Arms run from the body corners towards the rotor hubs. */
export const DRONE_ARMS = DRONE_ROTORS.map((r) => ({
  x1: r.x < 12 ? 10 : 14, y1: r.y < 12 ? 10 : 14, x2: r.x, y2: r.y,
}))
const OUTLINE = '#0b0f14'

/** Draws the drone into a size×size canvas area: a dark halo pass for contrast, then the colour pass. */
export function drawDrone(g: CanvasRenderingContext2D, size: number, colour: string): void {
  g.save()
  g.scale(size / 24, size / 24)
  g.lineCap = 'round'
  for (const [stroke, width] of [[OUTLINE, 3.6], [colour, 1.8]] as const) {
    g.strokeStyle = stroke
    g.lineWidth = width
    g.beginPath()
    for (const a of DRONE_ARMS) { g.moveTo(a.x1, a.y1); g.lineTo(a.x2, a.y2) }
    g.stroke()
    for (const r of DRONE_ROTORS) {
      g.beginPath(); g.arc(r.x, r.y, DRONE_ROTOR_R, 0, Math.PI * 2); g.stroke()
    }
    g.fillStyle = stroke
    const b = DRONE_BODY, pad = stroke === OUTLINE ? 0.9 : 0
    g.beginPath()
    g.roundRect(b.x - pad, b.y - pad, b.size + 2 * pad, b.size + 2 * pad, b.r + pad)
    g.fill()
  }
  g.restore()
}

/** Map image for MapLibre's addImage (null where canvas is unavailable). */
export function droneImage(size: number, colour: string): ImageData | null {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')
  if (!g) return null
  drawDrone(g, size, colour)
  return g.getImageData(0, 0, size, size)
}
