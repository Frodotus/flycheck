import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import worker from "../src/index"
import fixture from "./adsb_point.json"

const FIXTURE = JSON.stringify(fixture)
const ORIGIN = "https://flycheck.fi"

class FakeCache {
  store = new Map<string, Response>()
  async match(req: Request | string) {
    const k = typeof req === "string" ? req : req.url
    return this.store.get(k)?.clone()
  }
  async put(req: Request | string, res: Response) {
    const k = typeof req === "string" ? req : req.url
    this.store.set(k, res.clone())
  }
}

let cache: FakeCache
let fetchMock: ReturnType<typeof vi.fn>
let pending: Promise<unknown>[]
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} }

const call = async (path: string, init?: RequestInit, env: Record<string, string> = { FLYK_RELAY: "off" }) => {
  const res = await worker.fetch(new Request("https://api.flycheck.fi" + path, init), env as never, ctx as never)
  await Promise.all(pending)
  return res
}

beforeEach(() => {
  cache = new FakeCache()
  pending = []
  fetchMock = vi.fn(async () => new Response(FIXTURE, { status: 200 }))
  vi.stubGlobal("fetch", fetchMock)
  vi.stubGlobal("caches", { default: cache })
})
afterEach(() => vi.unstubAllGlobals())

describe("validation", () => {
  it.each([
    "/traffic",
    "/traffic?lat=60.17",
    "/traffic?lat=abc&lon=24.9",
    "/traffic?lat=&lon=24.9",
    "/traffic?lat=Infinity&lon=24.9",
    "/traffic?lat=NaN&lon=24.9",
    "/traffic?lat=57.9&lon=24.9",
    "/traffic?lat=71.1&lon=24.9",
    "/traffic?lat=60.1&lon=17.9",
    "/traffic?lat=60.1&lon=33.1",
    "/traffic?lat=0x3C&lon=24.9",
    "/traffic?lat=6e1&lon=24.9",
    "/traffic?lat=60.123456789&lon=24.9",
    "/traffic?lat=%2060&lon=24.9",
    "/traffic?lat=60.&lon=24.9",
    "/traffic?lat=%2B60&lon=24.9",
  ])("%s -> 400, no upstream call", async (p) => {
    const res = await call(p)
    expect(res.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("traffic", () => {
  it("rounds to 0.01 deg for upstream and cache key", async () => {
    await call("/traffic?lat=60.17349&lon=24.94561")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.adsb.lol/v2/point/60.17/24.95/16")
    expect([...cache.store.keys()]).toEqual(["https://api.flycheck.fi/__cache/traffic/60.17/24.95"])
  })

  it("parses upstream like the Python parser", async () => {
    const res = await call("/traffic?lat=61.5&lon=25")
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(await res.json()).toEqual({
      available: true,
      aircraft: [
        { hex: "461f65", callsign: "FIN5Z", lat: 61.651333, lon: 24.832667, alt_ft: 29875, gs_kt: 416.0, track: 0.18, seen_s: 2.9 },
        { hex: "4601f8", callsign: "FIN8PK", lat: 61.447243, lon: 25.760313, alt_ft: 19625, gs_kt: 271.0, track: 23.0, seen_s: 5.6 },
      ],
    })
  })

  it("handles ground, alt_geom fallback, missing position, callsign fallbacks", async () => {
    const body = JSON.stringify({
      ac: [
        { hex: "a", flight: " ", r: "OH-X", lat: 60, lon: 24, alt_baro: "ground" },
        { hex: "b", lat: 60, lon: 24, alt_geom: 1200.7, gs: "x" },
        { hex: "c", flight: "ABC1", lat: null, lon: 24 },
        { hex: "d", lat: 60, lon: 24, alt_baro: true, seen: 1.5, track: 90 },
      ],
    })
    fetchMock.mockResolvedValueOnce(new Response(body))
    const j = (await (await call("/traffic?lat=60&lon=24")).json()) as { aircraft: Record<string, unknown>[] }
    expect(j.aircraft).toEqual([
      { hex: "a", callsign: "OH-X", lat: 60, lon: 24, alt_ft: 0, gs_kt: null, track: null, seen_s: 0 },
      { hex: "b", callsign: "b", lat: 60, lon: 24, alt_ft: 1200, gs_kt: null, track: null, seen_s: 0 },
      { hex: "d", callsign: "d", lat: 60, lon: 24, alt_ft: null, gs_kt: null, track: 90, seen_s: 1.5 },
    ])
  })

  it("serves the second request from cache", async () => {
    await call("/traffic?lat=60.171&lon=24.949")
    const res = await call("/traffic?lat=60.1699&lon=24.9501")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(((await res.json()) as { available: boolean }).available).toBe(true)
  })

  it("seen_s is the age of the position (seen_pos), falling back to seen", async () => {
    const body = JSON.stringify({ ac: [
      { hex: "a", lat: 60, lon: 24, seen: 0.2, seen_pos: 7.4 },
      { hex: "b", lat: 60, lon: 24, seen: 3 },
    ] })
    fetchMock.mockResolvedValueOnce(new Response(body))
    const j = (await (await call("/traffic?lat=60&lon=24")).json()) as { aircraft: { seen_s: number }[] }
    expect(j.aircraft.map((a) => a.seen_s)).toEqual([7.4, 3])
  })

  it("a cached answer is aged by the time it sat in the cache; clients are told not to cache it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-12-09T12:00:00Z"))
      const body = JSON.stringify({ ac: [{ hex: "a", lat: 60, lon: 24, seen_pos: 2 }] })
      fetchMock.mockResolvedValueOnce(new Response(body))
      const first = await call("/traffic?lat=60&lon=24")
      expect(first.headers.get("cache-control")).toBe("no-store")
      const j1 = (await first.json()) as Record<string, unknown> & { aircraft: { seen_s: number }[] }
      expect(j1.aircraft[0].seen_s).toBe(2)
      expect(j1).not.toHaveProperty("fetched_ms")
      vi.setSystemTime(new Date("2026-12-09T12:00:12.300Z"))
      const j2 = (await (await call("/traffic?lat=60&lon=24")).json()) as { aircraft: { seen_s: number }[] }
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(j2.aircraft[0].seen_s).toBe(14.3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("caches for 15 s", async () => {
    await call("/traffic?lat=60&lon=24")
    const cached = [...cache.store.values()][0]
    expect(cached.headers.get("cache-control")).toBe("public, max-age=15")
  })

  it.each([
    ["network error", () => Promise.reject(new TypeError("boom"))],
    ["http 500", () => Promise.resolve(new Response("x", { status: 500 }))],
    ["http 429", () => Promise.resolve(new Response("x", { status: 429 }))],
    ["bad json", () => Promise.resolve(new Response("not json"))],
  ])("upstream failure (%s) -> 200 available:false, not cached", async (_n, impl) => {
    fetchMock.mockImplementationOnce(impl as never)
    const res = await call("/traffic?lat=60&lon=24")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ available: false, aircraft: [] })
    expect(cache.store.size).toBe(0)
  })

  it("sends a User-Agent upstream (traffic and flyk)", async () => {
    const UA = "flycheck-relay/0.1 (+https://flycheck.fi)"
    await call("/traffic?lat=60&lon=24")
    expect(new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers).get("user-agent")).toBe(UA)
    await call("/flyk/reservations", undefined, { FLYK_RELAY: "on" })
    expect(new Headers((fetchMock.mock.calls[1][1] as RequestInit).headers).get("user-agent")).toBe(UA)
  })

  it("available:false response is no-store", async () => {
    fetchMock.mockRejectedValueOnce(new Error("x"))
    const res = await call("/traffic?lat=60&lon=24")
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  it("passes a 5 s abort signal upstream", async () => {
    await call("/traffic?lat=60&lon=24")
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })
})

describe("CORS", () => {
  it.each(["https://flycheck.fi", "https://flycheck.pages.dev", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:5173"])(
    "echoes allowed origin %s",
    async (o) => {
      const res = await call("/traffic?lat=60&lon=24", { headers: { Origin: o } })
      expect(res.headers.get("access-control-allow-origin")).toBe(o)
      expect(res.headers.get("vary")).toContain("Origin")
    },
  )

  it("does not echo a disallowed origin, still varies", async () => {
    const res = await call("/traffic?lat=60&lon=24", { headers: { Origin: "https://evil.example" } })
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
    expect(res.headers.get("vary")).toContain("Origin")
  })

  it("applies CORS on cached responses and errors", async () => {
    await call("/traffic?lat=60&lon=24")
    const hit = await call("/traffic?lat=60&lon=24", { headers: { Origin: ORIGIN } })
    expect(hit.headers.get("access-control-allow-origin")).toBe(ORIGIN)
    const bad = await call("/traffic", { headers: { Origin: ORIGIN } })
    expect(bad.status).toBe(400)
    expect(bad.headers.get("access-control-allow-origin")).toBe(ORIGIN)
  })

  it("answers preflight for allowed origin", async () => {
    const res = await call("/traffic", {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET" },
    })
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN)
    expect(res.headers.get("access-control-allow-methods")).toContain("GET")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("preflight for disallowed origin has no allow-origin", async () => {
    const res = await call("/traffic", { method: "OPTIONS", headers: { Origin: "https://evil.example" } })
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
  })
})

describe("routing", () => {
  it("unknown path -> 404, no upstream", async () => {
    for (const p of ["/", "/foo", "/traffic/x", "/flyk", "/flyk/other", "/flyk/https://evil.example/x"]) {
      expect((await call(p, undefined, { FLYK_RELAY: "on" })).status).toBe(404)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("/flyk is 404 when relay off (default/unset)", async () => {
    expect((await call("/flyk/announcements")).status).toBe(404)
    expect((await call("/flyk/announcements", undefined, {})).status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ["announcements", "https://flyk.com/api/announcements/announcements.geojson"],
    ["reservations", "https://flyk.com/api/reservations.geojson"],
    ["supplements", "https://flyk.com/api/supplements.geojson"],
  ])("/flyk/%s on -> fixed URL only, cached 60 s", async (name, url) => {
    fetchMock.mockResolvedValueOnce(new Response('{"features":[]}', { headers: { "content-type": "application/geo+json" } }))
    const res = await call(`/flyk/${name}?url=https://evil.example&x=1`, { headers: { Origin: ORIGIN } }, { FLYK_RELAY: "on" })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"features":[]}')
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(url)
    expect([...cache.store.values()][0].headers.get("cache-control")).toBe("public, max-age=60")
    await call(`/flyk/${name}`, undefined, { FLYK_RELAY: "on" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("/flyk upstream failure -> 502 not cached", async () => {
    fetchMock.mockRejectedValueOnce(new Error("x"))
    expect((await call("/flyk/reservations", undefined, { FLYK_RELAY: "on" })).status).toBe(502)
    expect(cache.store.size).toBe(0)
  })

  it("non-GET on traffic -> 405", async () => {
    expect((await call("/traffic?lat=60&lon=24", { method: "POST" })).status).toBe(405)
  })
})

describe("privacy", () => {
  it("never logs request URLs or positions", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m))
    fetchMock.mockRejectedValueOnce(new Error("upstream https://api.adsb.lol/v2/point/60.17/24.95/16"))
    await call("/traffic?lat=60.17349&lon=24.94561")
    await call("/traffic?lat=99&lon=24.94561")
    await call("/traffic?lat=60.17349&lon=24.94561")
    await call("/flyk/announcements", undefined, { FLYK_RELAY: "on" })
    for (const s of spies) expect(s).not.toHaveBeenCalled()
    spies.forEach((s) => s.mockRestore())
  })
})
