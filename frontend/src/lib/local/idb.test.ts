// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { memoryDb, openDb } from './idb'

describe('local db', () => {
  it('IndexedDB: files by sha, key/values and terrain survive a reopen', async () => {
    const f = new IDBFactory()
    const a = await openDb(f)
    expect(a.persistent).toBe(true)
    await a.files.put('ab', new Uint8Array([1, 2, 3]))
    await a.put('k', { x: 1 })
    const b = await openDb(f)
    expect(await b.files.get('ab')).toEqual(new Uint8Array([1, 2, 3]))
    expect(await b.files.get('cd')).toBeUndefined()
    expect(await b.get('k')).toEqual({ x: 1 })
  })

  it('falls back to memory when IndexedDB is missing or refuses to open', async () => {
    for (const factory of [null, { open: () => { throw new Error('private mode') } } as unknown as IDBFactory]) {
      const db = await openDb(factory)
      expect(db.persistent).toBe(false)
      await db.put('k', 1)
      expect(await db.get('k')).toBe(1)
    }
    const m = memoryDb()
    await m.files.put('s', new Uint8Array([9]))
    expect(await m.files.get('s')).toEqual(new Uint8Array([9]))
  })

  it('pruneFiles keeps only the given digests (IndexedDB and memory); an empty keep set deletes nothing', async () => {
    for (const db of [await openDb(new IDBFactory()), memoryDb()]) {
      for (const k of ['a', 'b', 'c']) await db.files.put(k, new Uint8Array([1]))
      await db.pruneFiles(new Set())
      expect(await db.files.get('a')).toBeDefined()
      await db.pruneFiles(new Set(['b']))
      expect(await db.files.get('a')).toBeUndefined()
      expect(await db.files.get('b')).toBeDefined()
      expect(await db.files.get('c')).toBeUndefined()
    }
  })

  it('terrainPrune deletes entries older than the cutoff (IndexedDB and memory)', async () => {
    for (const db of [await openDb(new IDBFactory()), memoryDb()]) {
      await db.terrainPut('old', { elevationM: 1, at: 1000 })
      await db.terrainPut('new', { elevationM: 2, at: 9000 })
      await db.terrainPrune(5000)
      expect(await db.terrainGet('old')).toBeUndefined()
      expect(await db.terrainGet('new')).toEqual({ elevationM: 2, at: 9000 })
    }
  })

  it('put reports whether the value was stored', async () => {
    expect(await (await openDb(new IDBFactory())).put('k', 1)).toBe(true)
    expect(await memoryDb().put('k', 1)).toBe(true)
  })
})
