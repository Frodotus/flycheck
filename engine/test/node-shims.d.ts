// Minimal Node typings for the tests (the engine itself has no Node/DOM dependency).
declare module 'node:fs/promises' {
  export function readFile(path: string): Promise<Uint8Array>
}
declare class TextEncoder {
  encode(s: string): Uint8Array
}
declare class TextDecoder {
  decode(b: Uint8Array): string
}
declare const console: { log(...args: unknown[]): void }
declare const process: { env: Record<string, string | undefined> }
declare module 'node:zlib' {
  export function gunzipSync(b: Uint8Array): Uint8Array
}
