// `npm run dev` serves the app on :5173 with VITE_DATA_BASE=/data; /data (and /api) are forwarded to
// the local FastAPI service. Backend address: VITE_DEV_BACKEND (default http://127.0.0.1:8765).
export const DEFAULT_DEV_BACKEND = 'http://127.0.0.1:8765'

export function devProxy(env: Record<string, string | undefined> = process.env) {
  const target = env.VITE_DEV_BACKEND?.trim() || DEFAULT_DEV_BACKEND
  return {
    '/data': { target, changeOrigin: false },
    '/api': { target, changeOrigin: false },
  }
}
