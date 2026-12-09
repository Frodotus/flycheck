// A basemap style can name an image its own sprite does not have (OpenFreeMap's dark style asks for
// "wood-pattern"), which MapLibre reports as a console warning. Give it a transparent 1x1 stand-in instead.
interface ImageMap {
  hasImage(id: string): boolean
  addImage(id: string, img: { width: number; height: number; data: Uint8Array }): void
}

export function fillMissingImage(map: ImageMap, id: string): void {
  if (map.hasImage(id)) return
  map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) })
}
