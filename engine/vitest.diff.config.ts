import { defineConfig } from 'vitest/config'

// `npm run test:diff`: the differential test against goldens from lennatys/build/golden.py.
export default defineConfig({
  test: { include: ['test/differential.test.ts'], testTimeout: 600_000 },
})
