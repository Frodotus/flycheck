// FlyCheck relay Worker (api.flycheck.fi): live air traffic from adsb.lol and an
// optional Flyk feed fallback. Stateless; never logs requests or positions; only ever
// fetches the fixed upstream URLs below (never a user-supplied URL).

export interface Env {
  FLYK_RELAY?: string
}

interface Aircraft {
  hex: string
  callsign: string
  lat: number
  lon: number
  alt_ft: number | null
  gs_kt: number | null
  track: number | null
  seen_s: number
}

const ADSB_URL = "https://api.adsb.lol/v2/point"
const RADIUS_NM = 16 // mirrors TRAFFIC_RADIUS_NM in lennatys/store.py
const TRAFFIC_TTL = 15
const FLYK_TTL = 60
const UPSTREAM_TIMEOUT_MS = 5000
const CACHE_HOST = "https://api.flycheck.fi/__cache"

const FLYK_URLS: Record<string, string> = {
  announcements: "https://flyk.com/api/announcements/announcements.geojson",
  reservations: "https://flyk.com/api/reservations.geojson",
  supplements: "https://flyk.com/api/supplements.geojson",
}

const ALLOWED_ORIGINS = new Set([
  "https://flycheck.fi",
  "https://flycheck.pages.dev",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:5173",
])

const COORD_RE = /^-?\d{1,3}(\.\d{1,8})?$/
const USER_AGENT = "flycheck-relay/0.1 (+https://flycheck.fi)"

const LAT_RANGE = [58, 71] as const
const LON_RANGE = [18, 33] as const

function withCors(res: Response, origin: string | null): Response {
  const out = new Response(res.body, res)
  out.headers.append("Vary", "Origin")
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    out.headers.set("Access-Control-Allow-Origin", origin)
  }
  return out
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extra },
  })
}

function parseCoord(raw: string | null, [lo, hi]: readonly [number, number]): number | null {
  if (raw === null || !COORD_RE.test(raw)) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

/** Port of lennatys.sources.adsb.parse_adsb. */
export function parseAdsb(data: unknown): Aircraft[] {
  const ac = (data as { ac?: unknown } | null)?.ac
  if (!Array.isArray(ac)) return []
  const out: Aircraft[] = []
  for (const a of ac as Record<string, unknown>[]) {
    if (a.lat == null || a.lon == null) continue
    const hex = String(a.hex ?? "")
    const flight = typeof a.flight === "string" ? a.flight.trim() : ""
    const callsign = flight || (typeof a.r === "string" && a.r ? a.r : "") || hex
    const baro = a.alt_baro
    let alt: number | null
    if (baro === "ground") alt = 0
    else if (typeof baro === "number") alt = Math.trunc(baro)
    else if (typeof a.alt_geom === "number") alt = Math.trunc(a.alt_geom)
    else alt = null
    out.push({
      hex,
      callsign,
      lat: Number(a.lat),
      lon: Number(a.lon),
      alt_ft: alt,
      gs_kt: num(a.gs),
      track: num(a.track),
      seen_s: num(a.seen_pos) ?? num(a.seen) ?? 0, // age of the position (seen = any message, ~always 0)
    })
  }
  return out
}

async function cachedGet(
  key: string,
  ctx: ExecutionContext,
  produce: () => Promise<Response | null>,
): Promise<Response | null> {
  const cache = caches.default
  const hit = await cache.match(key)
  if (hit) return hit
  const res = await produce()
  if (res) ctx.waitUntil(cache.put(key, res.clone()))
  return res
}

async function traffic(url: URL, ctx: ExecutionContext): Promise<Response> {
  const lat = parseCoord(url.searchParams.get("lat"), LAT_RANGE)
  const lon = parseCoord(url.searchParams.get("lon"), LON_RANGE)
  if (lat === null || lon === null) return json({ error: "invalid lat/lon" }, 400)
  const rlat = (Math.round(lat * 100) / 100).toFixed(2)
  const rlon = (Math.round(lon * 100) / 100).toFixed(2)

  const res = await cachedGet(`${CACHE_HOST}/traffic/${rlat}/${rlon}`, ctx, async () => {
    try {
      const up = await fetch(`${ADSB_URL}/${rlat}/${rlon}/${RADIUS_NM}`, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      })
      if (!up.ok) return null
      const aircraft = parseAdsb(await up.json())
      return json({ available: true, aircraft, fetched_ms: Date.now() }, 200, { "Cache-Control": `public, max-age=${TRAFFIC_TTL}` })
    } catch {
      return null
    }
  })
  if (!res) return json({ available: false, aircraft: [] }, 200, { "Cache-Control": "no-store" })
  // Ages are as of the upstream fetch: add the time the answer sat in our cache. Clients must not cache
  // it again (the ages would freeze there).
  const { fetched_ms, ...body } = (await res.json()) as { fetched_ms?: number; aircraft: Aircraft[] }
  const age = typeof fetched_ms === "number" ? Math.max(0, (Date.now() - fetched_ms) / 1000) : 0
  for (const a of body.aircraft) a.seen_s = Math.round((a.seen_s + age) * 10) / 10
  return json(body, 200, { "Cache-Control": "no-store" })
}

async function flyk(name: string, ctx: ExecutionContext): Promise<Response> {
  const target = FLYK_URLS[name]
  const res = await cachedGet(`${CACHE_HOST}/flyk/${name}`, ctx, async () => {
    try {
      const up = await fetch(target, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) })
      if (!up.ok) return null
      return new Response(up.body, {
        status: 200,
        headers: {
          "Content-Type": up.headers.get("Content-Type") ?? "application/json",
          "Cache-Control": `public, max-age=${FLYK_TTL}`,
        },
      })
    } catch {
      return null
    }
  })
  return res ?? json({ error: "upstream unavailable" }, 502)
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const isTraffic = path === "/traffic"
  const flykName = path.startsWith("/flyk/") ? path.slice(6) : null
  const isFlyk =
    env.FLYK_RELAY === "on" && flykName !== null && Object.hasOwn(FLYK_URLS, flykName)

  if (!isTraffic && !isFlyk) return json({ error: "not found" }, 404)
  if (request.method !== "GET") return json({ error: "method not allowed" }, 405, { Allow: "GET, OPTIONS" })
  return isTraffic ? traffic(url, ctx) : flyk(flykName as string, ctx)
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = request.headers.get("Origin")
    if (request.method === "OPTIONS") {
      const pre = new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
        },
      })
      return withCors(pre, origin)
    }
    return withCors(await route(request, env, ctx), origin)
  },
}
