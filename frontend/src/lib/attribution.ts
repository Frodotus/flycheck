// Map credits (© OpenStreetMap contributors, OpenFreeMap, © OpenMapTiles, MML): the OSMF attribution guidelines
// want them on the map when it first shows, and allow fading them on map interaction or after five seconds,
// as long as the licence info stays findable (the About sheet in the menu lists every source and licence).
export const ATTRIB_FADE_MS = 5000

/** Fades the map credits under `root` after ATTRIB_FADE_MS or on the first touch/scroll of the map. */
export function fadeAttribution(root: HTMLElement): () => void {
  const fade = () => {
    stop()
    root.querySelector('.maplibregl-ctrl-attrib')?.classList.add('faded')
  }
  const timer = setTimeout(fade, ATTRIB_FADE_MS)
  root.addEventListener('pointerdown', fade)
  root.addEventListener('wheel', fade)
  function stop() {
    clearTimeout(timer)
    root.removeEventListener('pointerdown', fade)
    root.removeEventListener('wheel', fade)
  }
  return stop
}
