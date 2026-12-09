// No-photography sign for aerial photography restriction areas (24×24 units), as Flyk shows it:
// a dark camera on a white disc, crossed out with a red ring and slash.
const RED = '#dc2626'
const CAMERA = '#1f2937'

export function drawNoPhoto(g: CanvasRenderingContext2D, size: number): void {
  g.save()
  g.scale(size / 24, size / 24)
  g.beginPath(); g.arc(12, 12, 10.5, 0, Math.PI * 2)
  g.fillStyle = '#ffffff'; g.fill()
  // camera: body, viewfinder bump, lens
  g.fillStyle = CAMERA
  g.beginPath(); g.roundRect(6.5, 9, 11, 7.5, 1.2); g.fill()
  g.beginPath(); g.roundRect(9.5, 7.5, 4, 2, 0.6); g.fill()
  g.beginPath(); g.arc(12, 12.75, 2.6, 0, Math.PI * 2)
  g.fillStyle = '#ffffff'; g.fill()
  g.beginPath(); g.arc(12, 12.75, 1.5, 0, Math.PI * 2)
  g.fillStyle = CAMERA; g.fill()
  // red ring and slash on top
  g.strokeStyle = RED; g.lineWidth = 2.4; g.lineCap = 'round'
  g.beginPath(); g.arc(12, 12, 9.3, 0, Math.PI * 2); g.stroke()
  g.beginPath(); g.moveTo(5.4, 5.4); g.lineTo(18.6, 18.6); g.stroke()
  g.restore()
}

/** Map image for MapLibre's addImage (null where canvas is unavailable). */
export function noPhotoImage(size: number): ImageData | null {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')
  if (!g) return null
  drawNoPhoto(g, size)
  return g.getImageData(0, 0, size, size)
}
