// `npm run dev` serves the app on :5173 with VITE_DATA_BASE=/data; /data is forwarded to the published
// static data (https://data.flycheck.fi), or to VITE_DEV_DATA (e.g. a local static server of a build).
export const DEFAULT_DEV_DATA = 'https://data.flycheck.fi'

export function devProxy(env: Record<string, string | undefined> = process.env) {
  const target = env.VITE_DEV_DATA?.trim() || DEFAULT_DEV_DATA
  return {
    '/data': { target, changeOrigin: true, rewrite: (path: string) => path.replace(/^\/data/, '') },
  }
}
