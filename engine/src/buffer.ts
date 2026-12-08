// Planar buffer + union outline for the A3 150 m map layer (display only, never a rule input).
//
// The union of the polygons buffered by `radiusM` is computed on a distance raster: the polygons
// are rasterised onto grid nodes of spacing h (interior nodes plus nodes next to every edge), an
// exact Euclidean distance transform gives every node's distance to the nearest polygon node, and
// marching squares traces the level T = radiusM + margin. This is robust (no polygon clipping
// topology to fail on thousands of overlapping areas) and its error is bounded by h:
//
//   the traced line never lies inside the true buffer (it may lie outside it by at most ~7 h).
//
// Proof sketch: every polygon point is within 1.66 h of a seed node (interior nodes: √2/2 h; the
// edge walk marks the nearest node of samples h/4 apart), and every seed is within √2/2 h of the
// polygon. A point x of the true buffer has cell corners within √2 h whose raster distance is at
// most r + √2 h + 1.66 h < r + 3.1 h; with T ≥ that, all four corners are inside, so x is inside
// the traced region. Douglas–Peucker simplification (tolerance h/2) is paid for by T as well.
// The caller picks h from the view size, so the error stays near a screen pixel.

/** Rings of one polygon (outer first, then holes), planar metres. */
export type PlanarPolygon = number[][][]
/** [minX, minY, maxX, maxY] in planar metres. */
export type PlanarBox = [number, number, number, number]

export interface BufferOptions {
  /** Largest number of raster nodes (default 3 000 000); h grows to stay within it. */
  maxNodes?: number
  /** Smallest node spacing, metres (default 1). */
  minCellM?: number
  /** Largest node spacing, metres (default 25); wins over maxNodes. */
  maxCellM?: number
}

export interface BufferOutline {
  /** Polylines (planar metres) of the buffer boundary inside the window widened by radiusM. */
  lines: number[][][]
  /** Node spacing used (metres): the line lies at most ~7 cellM outside the true buffer. */
  cellM: number
}

/** Polygons outside the window widened by this much (metres) cannot change the outline. */
export function bufferReachM(radiusM: number, maxCellM = 25): number {
  return 2 * radiusM + 6 * maxCellM
}

const INF = 1e20

/**
 * Boundary of the union of `polys` buffered by `radiusM`, clipped to `win` widened by `radiusM`
 * (as Python's buffer.intersection(win.buffer(r))). Polygons up to bufferReachM(radiusM) outside
 * the window must be passed for the outline to be complete there.
 */
export function bufferOutline(polys: PlanarPolygon[], radiusM: number, win: PlanarBox, opts: BufferOptions = {}): BufferOutline {
  const maxNodes = opts.maxNodes ?? 3_000_000
  const minCell = opts.minCellM ?? 1
  const maxCell = opts.maxCellM ?? 25
  const winW = Math.max(win[2] - win[0], 0)
  const winH = Math.max(win[3] - win[1], 0)
  // node spacing from the domain size (domain = window + 2r + 6h around it)
  let h = minCell
  for (let i = 0; i < 4; i++) {
    const pad = 2 * radiusM + 6 * h
    const area = (winW + 2 * pad) * (winH + 2 * pad)
    h = Math.min(maxCell, Math.max(minCell, Math.sqrt(area / maxNodes)))
  }
  const tol = h / 2
  const T = radiusM + 3.2 * h + tol
  const pad = 2 * radiusM + 6 * h
  const X0 = win[0] - pad
  const Y0 = win[1] - pad
  const nx = Math.ceil((winW + 2 * pad) / h) + 1
  const ny = Math.ceil((winH + 2 * pad) / h) + 1
  const X1 = X0 + (nx - 1) * h
  const Y1 = Y0 + (ny - 1) * h

  // --- seeds ------------------------------------------------------------------------------------
  const f = new Float32Array(nx * ny).fill(INF)
  let seeds = 0
  const seed = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= nx || j >= ny) return
    const k = j * nx + i
    if (f[k] !== 0) {
      f[k] = 0
      seeds++
    }
  }
  for (const rings of polys) {
    if (!rings.length || rings[0].length < 3) continue
    let minY = Infinity
    let maxY = -Infinity
    for (const r of rings) for (const p of r) {
      if (p[1] < minY) minY = p[1]
      if (p[1] > maxY) maxY = p[1]
    }
    // interior nodes: even-odd over every ring of the polygon, row by row
    const j0 = Math.max(0, Math.ceil((minY - Y0) / h))
    const j1 = Math.min(ny - 1, Math.floor((maxY - Y0) / h))
    const xs: number[] = []
    for (let j = j0; j <= j1; j++) {
      const y = Y0 + j * h
      xs.length = 0
      for (const r of rings) {
        for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
          const [ax, ay] = r[a]
          const [bx, by] = r[b]
          if ((ay > y) !== (by > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax))
        }
      }
      xs.sort((p, q) => p - q)
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - X0) / h))
        const i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - X0) / h))
        for (let i = i0; i <= i1; i++) seed(i, j)
      }
    }
    // nodes next to every edge (thin areas and edges between nodes)
    for (const r of rings) {
      for (let a = 0; a + 1 < r.length; a++) {
        const seg = clipSegment(r[a], r[a + 1], [X0 - h, Y0 - h, X1 + h, Y1 + h])
        if (!seg) continue
        const [[ax, ay], [bx, by]] = seg
        const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (h / 4)))
        for (let s = 0; s <= n; s++) {
          const t = s / n
          seed(Math.round((ax + t * (bx - ax) - X0) / h), Math.round((ay + t * (by - ay) - Y0) / h))
        }
      }
    }
  }
  if (seeds === 0) return { lines: [], cellM: h }

  // --- exact Euclidean distance transform (Felzenszwalb & Huttenlocher), in node units² -----------
  const n = Math.max(nx, ny)
  const line = new Float64Array(n)
  const out = new Float64Array(n)
  const v = new Int32Array(n)
  const z = new Float64Array(n + 1)
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) line[j] = f[j * nx + i]
    edt1d(line, out, v, z, ny)
    for (let j = 0; j < ny; j++) f[j * nx + i] = out[j]
  }
  for (let j = 0; j < ny; j++) {
    const row = j * nx
    for (let i = 0; i < nx; i++) line[i] = f[row + i]
    edt1d(line, out, v, z, nx)
    for (let i = 0; i < nx; i++) f[row + i] = out[i]
  }
  // node value: distance in metres
  for (let k = 0; k < f.length; k++) f[k] = Math.sqrt(f[k]) * h

  // --- marching squares at level T, chained by grid-edge id ---------------------------------------
  const val = (i: number, j: number) => f[j * nx + i]
  // crossing point on a grid edge: horizontal (i,j)-(i+1,j) id 2k, vertical (i,j)-(i,j+1) id 2k+1
  const point = (id: number): number[] => {
    const k = id >> 1
    const i = k % nx
    const j = (k - i) / nx
    const a = f[k]
    if ((id & 1) === 0) {
      const b = f[k + 1]
      const t = (T - a) / (b - a)
      return [X0 + (i + t) * h, Y0 + j * h]
    }
    const b = f[k + nx]
    const t = (T - a) / (b - a)
    return [X0 + i * h, Y0 + (j + t) * h]
  }
  const next = new Map<number, number>() // directed: each segment from edge a to edge b
  const prev = new Map<number, number>()
  const link = (a: number, b: number) => {
    next.set(a, b)
    prev.set(b, a)
  }
  for (let j = 0; j + 1 < ny; j++) {
    for (let i = 0; i + 1 < nx; i++) {
      const v0 = val(i, j) <= T ? 1 : 0 // (i,j)
      const v1 = val(i + 1, j) <= T ? 1 : 0 // (i+1,j)
      const v2 = val(i + 1, j + 1) <= T ? 1 : 0 // (i+1,j+1)
      const v3 = val(i, j + 1) <= T ? 1 : 0 // (i,j+1)
      const c = v0 | (v1 << 1) | (v2 << 2) | (v3 << 3)
      if (c === 0 || c === 15) continue
      const k = j * nx + i
      const bottom = 2 * k
      const right = 2 * (k + 1) + 1
      const top = 2 * (k + nx)
      const left = 2 * k + 1
      // segments oriented with the inside on the left (one direction, so the pieces chain up)
      switch (c) {
        case 1: link(bottom, left); break
        case 2: link(right, bottom); break
        case 3: link(right, left); break
        case 4: link(top, right); break
        case 6: link(top, bottom); break
        case 7: link(top, left); break
        case 8: link(left, top); break
        case 9: link(bottom, top); break
        case 11: link(right, top); break
        case 12: link(left, right); break
        case 13: link(bottom, right); break
        case 14: link(left, bottom); break
        case 5: case 10: {
          // saddle: the centre value decides whether the inside corners connect
          const centre = (val(i, j) + val(i + 1, j) + val(i + 1, j + 1) + val(i, j + 1)) / 4 <= T
          if (c === 5) {
            if (centre) { link(bottom, right); link(top, left) } else { link(bottom, left); link(top, right) }
          } else if (centre) { link(left, bottom); link(right, top) } else { link(right, bottom); link(left, top) }
          break
        }
      }
    }
  }
  const chains: number[][][] = []
  const done = new Set<number>()
  const walk = (start: number) => {
    const pts: number[][] = [point(start)]
    done.add(start)
    let e = next.get(start)
    while (e !== undefined) {
      pts.push(point(e))
      if (done.has(e)) break // closed ring
      done.add(e)
      e = next.get(e)
    }
    chains.push(pts)
  }
  for (const s of next.keys()) if (!prev.has(s) && !done.has(s)) walk(s) // open chains first
  for (const s of next.keys()) if (!done.has(s)) walk(s) // then rings

  // --- clip to the window widened by r, simplify ----------------------------------------------------
  const clip: PlanarBox = [win[0] - radiusM, win[1] - radiusM, win[2] + radiusM, win[3] + radiusM]
  const lines: number[][][] = []
  for (const c of chains) for (const part of clipPolyline(c, clip)) {
    const s = simplify(part, tol)
    if (s.length >= 2) lines.push(s)
  }
  return { lines, cellM: h }
}

function edt1d(f: Float64Array, d: Float64Array, v: Int32Array, z: Float64Array, n: number): void {
  let k = 0
  v[0] = 0
  z[0] = -Infinity
  z[1] = Infinity
  const cut = (q: number, p: number) => (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p)
  for (let q = 1; q < n; q++) {
    let s = cut(q, v[k])
    while (s <= z[k]) {
      k--
      s = cut(q, v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const p = v[k]
    d[q] = (q - p) * (q - p) + f[p]
  }
}

/** Liang–Barsky: the part of segment a-b inside the box, or null. */
function clipSegment(a: number[], b: number[], box: PlanarBox): [number[], number[]] | null {
  let t0 = 0
  let t1 = 1
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const tests: [number, number][] = [[-dx, a[0] - box[0]], [dx, box[2] - a[0]], [-dy, a[1] - box[1]], [dy, box[3] - a[1]]]
  for (const [p, q] of tests) {
    if (p === 0) {
      if (q < 0) return null
    } else {
      const r = q / p
      if (p < 0) {
        if (r > t1) return null
        if (r > t0) t0 = r
      } else {
        if (r < t0) return null
        if (r < t1) t1 = r
      }
    }
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]]
}

/** The runs of a polyline inside the box. */
function clipPolyline(pts: number[][], box: PlanarBox): number[][][] {
  const out: number[][][] = []
  let cur: number[][] = []
  const same = (p: number[], q: number[]) => p[0] === q[0] && p[1] === q[1]
  for (let i = 0; i + 1 < pts.length; i++) {
    const seg = clipSegment(pts[i], pts[i + 1], box)
    if (!seg) {
      if (cur.length >= 2) out.push(cur)
      cur = []
      continue
    }
    if (cur.length && same(cur[cur.length - 1], seg[0])) cur.push(seg[1])
    else {
      if (cur.length >= 2) out.push(cur)
      cur = [seg[0], seg[1]]
    }
    if (!same(seg[1], pts[i + 1])) {
      out.push(cur)
      cur = []
    }
  }
  if (cur.length >= 2) out.push(cur)
  return out
}

/** Douglas–Peucker (iterative); keeps the end points (a closed ring stays closed). */
export function simplify(pts: number[][], tol: number): number[][] {
  if (pts.length <= 2) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = 1
  keep[pts.length - 1] = 1
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let worst = -1
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const d = segDist(pts[i], pts[a], pts[b])
      if (d > worst) {
        worst = d
        at = i
      }
    }
    if (at >= 0 && worst > tol) {
      keep[at] = 1
      stack.push([a, at], [at, b])
    }
  }
  return pts.filter((_, i) => keep[i])
}

function segDist(p: number[], a: number[], b: number[]): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const L = dx * dx + dy * dy
  let t = L === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}
