/**
 * Differential test: the TS engine answers every golden case like the Python rules.
 *
 * Goldens: `npm run test:diff` runs `python -m lennatys.build.golden` (lennatys/build/golden.py) on
 * the fixture build into test/fixtures/golden.json (not committed), then this file (excluded from
 * `npm test`, see vitest.diff.config.ts). Each group is (point, static variant, live variant, now,
 * spotter) with the Python /api/check/multi answer (lennatys.multi.check_multi) for all 13
 * categories; one case = one category row. Tolerances: Global Constraints of the Stage 3 plan.
 *
 * Env: GOLDEN (default test/fixtures/golden.json) and DATA_BASE (the static build to open; default
 * the golden's `data`). `npm run test:diff:real` generates goldens from the real all-Finland build
 * (golden.py --real) into test/fixtures/golden-real.json and runs this file on it.
 */
import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { StaticData, type FetchLike } from '../src/staticData'
import { buildContext, type LiveData } from '../src/context'
import { fromStored, type StoredArea } from '../src/temporaryState'
import { checkMulti, type MultiResult } from '../src/multi'
import { edgeLabel, render, type Reason } from '../src/reasons'
import { distanceToBoundary, projectGeometry, toXY, type PlanarGeom } from '../src/geo'
import { CATEGORIES } from '../src/categories'
import type { AerialArea, Aircraft, Announcement, Context } from '../src/models'

const GOLDEN = process.env.GOLDEN || 'test/fixtures/golden.json'
const MAX_SHOWN = Number(process.env.DIFF_SHOW) || 20 // failing groups printed in full

type Idx = number
interface GRow {
  category: string; label: string; verdict: string
  reasons: Idx[]; reasonsEn: Idx[]; reasonCodes: Idx[]; reason: Idx | null; reasonCode: Idx | null
  maxAglM: number | null; maxKg: number | null; observerAboveM: number | null
  lineM: number | null; nominalMaxM: number | null; zones: Idx; edges: Idx
}
interface GExpect {
  place: { density: { gridId: string; residents: number } | null; dense: boolean }
  shared: { verdict: string; reasons: Idx[]; reasonCodes: Idx[]; stale: string[] }
  rows: GRow[]
  announcementsNear: string[]; trafficNear: string[]; trafficAvailable: boolean
}
interface GLive {
  temporary: StoredArea[]; temporaryUnreadable: string[]
  announcements: (Omit<Announcement, 'start' | 'end'> & { start: string; end: string })[]
  reservations: LiveData['reservations']; terrainM: number | null; traffic: Aircraft[] | null; fresh: string[]
}
interface GZone { name: string; kind: string; floorM: number; ceilingM: number | null }
interface GEdge {
  name: string; kind: string; distanceM: number; bearing: string; inside: boolean
  point: [number, number]; landKind: string | null; labelFi: string; labelEn: string
}
interface Golden {
  mode?: 'real'; seed: number; count: number; data: string; built_at: string
  nows: Record<string, string>
  static_variants: Record<string, Record<string, string>>
  live_variants: Record<string, GLive | null>
  points: { lat: number; lon: number; label: string }[]
  table: unknown[]
  groups: { point: number; static: string; live: string; now: string; spotter: boolean; expect: GExpect }[]
  reasons: { reason: Reason; fi: string; en: string }[]
}

const enc = new TextEncoder()
const dec = new TextDecoder()

async function loadGolden(): Promise<Golden> {
  let raw: Uint8Array
  try {
    raw = await readFile(GOLDEN)
  } catch {
    throw new Error(`${GOLDEN} missing: run \`npm run test:diff\` (generates it with the Python rules)`)
  }
  return JSON.parse(dec.decode(raw)) as Golden
}

function liveOf(j: GLive | null): LiveData | null {
  if (j === null) return null
  return {
    temporary: j.temporary.map(fromStored),
    temporaryUnreadable: j.temporaryUnreadable,
    announcements: j.announcements.map((a) => ({ ...a, start: new Date(a.start), end: new Date(a.end) })),
    reservations: j.reservations,
    terrainM: j.terrainM,
    traffic: j.traffic,
    fresh: new Set(j.fresh),
  }
}

/**
 * Files from disk under `base`, with the variant's replacement texts (also under `base/current`
 * when the build is published there, i.e. the original file exists).
 */
function disk(base: string, over: Record<string, string>): FetchLike {
  return async (path: string) => {
    for (const [rel, text] of Object.entries(over)) {
      if (path === `${base}/${rel}`) return enc.encode(text)
      if (path === `${base}/current/${rel}`) return readFile(path).then(() => enc.encode(text))
    }
    return readFile(path)
  }
}

// --- comparison (Global Constraints tolerances) ---------------------------------------------------

const KG_PARAMS = new Set(['mass_kg', 'limit_kg'])
const near = (a: number | null, b: number | null, tol: number) =>
  a === null || b === null ? a === b : Math.abs(a - b) <= tol
const show = (v: unknown) => JSON.stringify(v)

function paramsDiff(got: Reason['params'], want: Reason['params']): string | null {
  const keys = new Set([...Object.keys(got), ...Object.keys(want)])
  for (const k of keys) {
    const g = got[k]
    const w = want[k]
    if (typeof g === 'number' && typeof w === 'number') {
      if (!near(g, w, KG_PARAMS.has(k) ? 0.01 : 1)) return `${k}: ${g} != ${w}`
    } else if (show(g) !== show(w)) return `${k}: ${show(g)} != ${show(w)}`
  }
  return null
}

function reasonsDiff(where: string, got: Reason[], want: Reason[], out: string[]) {
  if (got.length !== want.length || got.some((r, i) => r.code !== want[i].code)) {
    out.push(`${where} codes ${show(got.map((r) => r.code))} != ${show(want.map((r) => r.code))}`)
    return
  }
  got.forEach((r, i) => {
    const d = paramsDiff(r.params, want[i].params)
    if (d) out.push(`${where}[${i}] ${r.code} ${d}`)
  })
}

function textsDiff(where: string, got: string[], want: string[], out: string[]) {
  if (show(got) !== show(want)) {
    const i = got.findIndex((t, k) => t !== want[k])
    out.push(`${where} ${show(got[i] ?? null)} != ${show(want[i] ?? null)}` + (got.length !== want.length ? ` (lengths ${got.length}/${want.length})` : ''))
  }
}

function metresApart(a: [number, number], b: [number, number]): number {
  const [x1, y1] = toXY(a[1], a[0])
  const [x2, y2] = toXY(b[1], b[0])
  return Math.hypot(x1 - x2, y1 - y2)
}

/**
 * Degenerate edges (numerical noise, not semantics), dropped on both sides before comparing:
 * - a zone edge closer than ZERO_EDGE_M: the point lies on the zone boundary; nearest_edges skips
 *   distance 0, and whether GEOS (robust predicates) or the TS planar code lands on exactly 0 or
 *   on ~1e-10 m differs (its bearing is then noise too);
 * - the A3 edge when the point is within A3_ZERO_M of its land-use hit point (on the area boundary):
 *   Python's direction comes from a sub-millimetre vector (or none: dist == 0 -> no edge), so its
 *   bearing/point are undefined.
 * The remaining lists must agree; a list truncated to 3 may show one more edge per dropped one.
 * Edges whose distances tie within TIE_M (adjacent zones sharing a boundary: both are ~equally far,
 * the order is float noise) may come in either order; a tie group reaching the end of a full list
 * may have been cut differently, so its members there are not compared by identity.
 *
 * Other boundary noise (the point lies exactly on a boundary, so the predicate is decided by the
 * lat/lon round trip and differs between pyproj+GEOS and proj4+planar code):
 * - within CELL_ZERO_M of a 1 km population grid line, the cell is either neighbour: TS is re-run
 *   with Python's cell (everything else must then agree);
 * - within ZERO_EDGE_M of an aerial area boundary, aerial_photo for that area is dropped on both
 *   sides (TS is re-run without the area; it is information only).
 */
const ZERO_EDGE_M = 1e-6
const TIE_M = 1e-6
const A3_ZERO_M = 0.01
const CELL_ZERO_M = 1e-3
const CELL_M = 1000

function onCellLine(lat: number, lon: number): boolean {
  return toXY(lat, lon).some((v) => {
    const r = ((v % CELL_M) + CELL_M) % CELL_M
    return Math.min(r, CELL_M - r) < CELL_ZERO_M
  })
}

const planar = new WeakMap<AerialArea, PlanarGeom>()
/** Names of the aerial areas whose boundary passes within ZERO_EDGE_M of the point. */
function aerialOnBoundary(aerial: AerialArea[], lat: number, lon: number): Set<string> {
  const xy = toXY(lat, lon)
  const out = new Set<string>()
  for (const z of aerial) {
    let g = planar.get(z)
    if (!g) planar.set(z, (g = projectGeometry(z.geom)))
    if (distanceToBoundary(xy, g) < ZERO_EDGE_M) out.add(z.name)
  }
  return out
}

function edgesDiff(c: string, got: MultiResult['rows'][number]['edges'], want: GEdge[], a3Degenerate: boolean,
  out: string[]) {
  const keep = (e: { kind: string; distanceM: number }) =>
    e.kind === 'LANDUSE' ? !a3Degenerate : !(e.distanceM < ZERO_EDGE_M)
  const g = got.filter(keep)
  const w = want.filter(keep)
  const n = Math.min(g.length, w.length)
  const droppedG = got.length - g.length
  const droppedW = want.length - w.length
  if (g.length !== w.length && !(g.length < w.length ? w.length - g.length <= droppedG : g.length - w.length <= droppedW)) {
    out.push(`${c} edges ${show(got.map((e) => [e.name, e.distanceM]))} != ${show(want.map((e) => [e.name, e.distanceM]))}`)
    return
  }
  const id = (e: { name: string; kind: string; inside: boolean; landKind: string | null }) =>
    show([e.name, e.kind, e.inside, e.landKind])
  const tie = (a: number, b: number) => Math.abs(a - b) <= TIE_M
  for (let k = 0; k < n; k++) { // tied edges: take TS's tied one that matches Python's at k
    if (id(g[k]) === id(w[k])) continue
    const j = g.findIndex((e, i) => i > k && tie(e.distanceM, g[k].distanceM) && id(e) === id(w[k]))
    if (j > 0) [g[k], g[j]] = [g[j], g[k]]
  }
  // the tie group at the end of a full list (3): which members survived the cut is noise
  const full = got.length === 3 && want.length === 3
  const cutTie = (k: number) => full && g.slice(k).every((e) => tie(e.distanceM, g[k].distanceM))
    && w.slice(k).every((e) => tie(e.distanceM, g[k].distanceM))
  for (let k = 0; k < n; k++) {
    const e = g[k]
    const x = w[k]
    const bad: string[] = []
    if (id(e) !== id(x)) {
      if (cutTie(k)) continue
      bad.push(`got ${e.name} (${e.kind}, inside ${e.inside})`)
    }
    if (!near(e.distanceM, x.distanceM, 1)) bad.push(`distance ${e.distanceM} != ${x.distanceM}`)
    const apart = metresApart(e.point, x.point)
    if (!(apart <= 2)) bad.push(`point ${apart.toFixed(2)} m apart`)
    if (e.bearing !== x.bearing) bad.push(`bearing ${e.bearing} != ${x.bearing}`)
    if (edgeLabel(e, 'fi') !== x.labelFi || edgeLabel(e, 'en') !== x.labelEn) bad.push(`label ${edgeLabel(e, 'fi')} / ${edgeLabel(e, 'en')}`)
    if (bad.length) out.push(`${c} edge[${k}] ${x.name} (${x.kind}): ${bad.join('; ')}`)
  }
}

function compare(got: MultiResult, want: GExpect, T: (i: Idx) => unknown, a3Degenerate: boolean,
  dropAerial: Set<string> = new Set()): string[] {
  const out: string[] = []
  const R = (ix: Idx[]) => ix.map((i) => T(i) as Reason)
  const S = (ix: Idx[]) => ix.map((i) => T(i) as string)
  // Python's reasons without aerial_photo of the areas in dropAerial (codes and their parallel texts)
  const dropped = (r: Reason) => r.code === 'aerial_photo' && dropAerial.has(String(r.params.name))
  const without = (codes: Idx[], ...texts: Idx[][]) => {
    const keep = codes.map((i) => !dropped(T(i) as Reason))
    return [codes, ...texts].map((xs) => xs.length === codes.length ? xs.filter((_, k) => keep[k]) : xs)
  }
  if (dropAerial.size) {
    const [c, t] = without(want.shared.reasonCodes, want.shared.reasons)
    want = {
      ...want, shared: { ...want.shared, reasonCodes: c, reasons: t },
      rows: want.rows.map((w) => {
        const [rc, fi, en] = without(w.reasonCodes, w.reasons, w.reasonsEn)
        return { ...w, reasonCodes: rc, reasons: fi, reasonsEn: en }
      }),
    }
  }
  // place.areas (the header chips) is TS-only: Python has no such list, so compare density and dense
  const place = { density: got.place.density, dense: got.place.dense }
  if (show(place) !== show(want.place)) out.push(`place ${show(place)} != ${show(want.place)}`)
  if (got.shared.verdict !== want.shared.verdict) out.push(`shared.verdict ${got.shared.verdict} != ${want.shared.verdict}`)
  textsDiff('shared.reasons', got.shared.reasons, S(want.shared.reasons), out)
  reasonsDiff('shared.reasonCodes', got.shared.reasonCodes, R(want.shared.reasonCodes), out)
  if (show(got.shared.stale) !== show(want.shared.stale)) out.push(`shared.stale ${show(got.shared.stale)} != ${show(want.shared.stale)}`)
  const ids = (xs: { id?: string; hex?: string }[]) => xs.map((x) => x.id ?? x.hex)
  if (show(ids(got.announcementsNear)) !== show(want.announcementsNear)) out.push(`announcementsNear ${show(ids(got.announcementsNear))} != ${show(want.announcementsNear)}`)
  if (show(ids(got.trafficNear)) !== show(want.trafficNear)) out.push(`trafficNear ${show(ids(got.trafficNear))} != ${show(want.trafficNear)}`)
  if (got.trafficAvailable !== want.trafficAvailable) out.push(`trafficAvailable ${got.trafficAvailable} != ${want.trafficAvailable}`)
  if (got.rows.length !== want.rows.length) {
    out.push(`rows ${got.rows.length} != ${want.rows.length}`)
    return out
  }
  got.rows.forEach((g, i) => {
    const w = want.rows[i]
    const c = `${w.category}:`
    if (g.category !== w.category || g.label !== w.label) out.push(`${c} category/label ${g.category}/${g.label}`)
    if (g.verdict !== w.verdict) out.push(`${c} verdict ${g.verdict} != ${w.verdict}`)
    if (!near(g.maxAglM, w.maxAglM, 0.5)) out.push(`${c} maxAglM ${g.maxAglM} != ${w.maxAglM}`)
    if (!near(g.maxKg, w.maxKg, 0.01)) out.push(`${c} maxKg ${g.maxKg} != ${w.maxKg}`)
    if (!near(g.observerAboveM, w.observerAboveM, 0.5)) out.push(`${c} observerAboveM ${g.observerAboveM} != ${w.observerAboveM}`)
    if (g.lineM !== w.lineM) out.push(`${c} lineM ${g.lineM} != ${w.lineM}`)
    if (g.nominalMaxM !== w.nominalMaxM) out.push(`${c} nominalMaxM ${g.nominalMaxM} != ${w.nominalMaxM}`)
    reasonsDiff(`${c} reasonCodes`, g.reasonCodes, R(w.reasonCodes), out)
    textsDiff(`${c} reasons(fi)`, g.reasons, S(w.reasons), out)
    textsDiff(`${c} reasons(en)`, g.reasonCodes.map((r) => render(r, 'en')), S(w.reasonsEn), out)
    if (g.reason !== (w.reason === null ? null : T(w.reason))) out.push(`${c} reason ${show(g.reason)} != ${show(w.reason === null ? null : T(w.reason))}`)
    reasonsDiff(`${c} reasonCode`, g.reasonCode ? [g.reasonCode] : [], w.reasonCode === null ? [] : R([w.reasonCode]), out)
    const zones = T(w.zones) as GZone[]
    if (g.zones.length !== zones.length) out.push(`${c} zones ${show(g.zones)} != ${show(zones)}`)
    else g.zones.forEach((z, k) => {
      const e = zones[k]
      if (z.name !== e.name || z.kind !== e.kind || !near(z.floorM, e.floorM, 0.5) || !near(z.ceilingM, e.ceilingM, 0.5)) {
        out.push(`${c} zone[${k}] ${show(z)} != ${show(e)}`)
      }
    })
    edgesDiff(c, g.edges, T(w.edges) as GEdge[], a3Degenerate, out)
  })
  return out
}

// --- the test -------------------------------------------------------------------------------------

describe('differential: TS engine vs Python rules', async () => {
  const golden = await loadGolden()
  const T = (i: Idx) => golden.table[i]

  const minCases = golden.mode === 'real' ? 20_000 : 5000
  const base = process.env.DATA_BASE || golden.data

  it(`has at least ${minCases} cases (${golden.count} in ${golden.groups.length} groups)`, () => {
    expect(golden.groups.length * Object.keys(CATEGORIES).length).toBe(golden.count)
    expect(golden.count).toBeGreaterThanOrEqual(minCases)
  })

  it('renders the reason boundary cases (fi and en) like Python', () => {
    const diffs: string[] = []
    for (const c of golden.reasons) {
      const fi = render(c.reason, 'fi')
      const en = render(c.reason, 'en')
      if (fi !== c.fi || en !== c.en) diffs.push(`${show(c.reason)}: ${show([fi, en])} != ${show([c.fi, c.en])}`)
    }
    if (diffs.length) console.log(`${diffs.length} rendering diffs:\n` + diffs.slice(0, MAX_SHOWN).join('\n'))
    expect(diffs.length).toBe(0)
  })

  it('answers every case like Python', async () => {
    const data: Record<string, StaticData> = {}
    for (const [name, over] of Object.entries(golden.static_variants)) {
      data[name] = await StaticData.open(disk(base, over), base, () => new Date(golden.nows.n0))
    }
    const live = Object.fromEntries(Object.entries(golden.live_variants).map(([k, v]) => [k, liveOf(v)]))
    const ids = Object.keys(CATEGORIES)
    const failures: string[] = []
    let failingGroups = 0
    const byLabel = new Map<string, number>() // point label kind -> failing groups (diagnostics)
    for (const [gi, g] of golden.groups.entries()) {
      const p = golden.points[g.point]
      const now = new Date(golden.nows[g.now])
      let got: MultiResult
      let diffs: string[]
      try {
        let ctx: Context = buildContext(data[g.static], live[g.live], p.lat, p.lon, now)
        const want = g.expect.place.density
        if (want && ctx.density && ctx.density.gridId !== want.gridId && onCellLine(p.lat, p.lon)) {
          ctx = { ...ctx, density: { ...want } } // on a cell line: Python's neighbour cell
        }
        const dropAerial = aerialOnBoundary(ctx.aerial, p.lat, p.lon)
        if (dropAerial.size) ctx = { ...ctx, aerial: ctx.aerial.filter((z) => !dropAerial.has(z.name)) }
        got = checkMulti(p.lat, p.lon, ids, g.spotter, ctx)
        const hit = ctx.landuse?.[0]
        diffs = compare(got, g.expect, T, hit !== undefined && metresApart(hit.point, [p.lon, p.lat]) < A3_ZERO_M, dropAerial)
      } catch (e) {
        diffs = [`threw ${String(e)}`]
      }
      if (diffs.length) {
        failingGroups++
        const kind = p.label.replace(/^(zone|landuse|aerial|aerodrome|population) [^:]*:/, '$1:')
        byLabel.set(kind, (byLabel.get(kind) ?? 0) + 1)
        if (failures.length < MAX_SHOWN) {
          failures.push(`#${gi} point ${show(p)} static=${g.static} live=${g.live} now=${g.now}(${golden.nows[g.now]}) spotter=${g.spotter}\n  `
            + diffs.slice(0, 8).join('\n  '))
        }
      }
    }
    if (failures.length) {
      console.log(`${failingGroups} of ${golden.groups.length} groups differ (by point kind: ${show(Object.fromEntries(byLabel))}); `
        + `first ${failures.length}:\n${failures.join('\n')}`)
    }
    expect(failingGroups).toBe(0)
  })
})
