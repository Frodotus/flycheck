import { defineConfig } from 'vitest/config'

// `npm run test:diff`: the regression test against the frozen goldens (test/fixtures/golden.json.gz).
export default defineConfig({
  test: { include: ['test/differential.test.ts'], testTimeout: 600_000 },
})
