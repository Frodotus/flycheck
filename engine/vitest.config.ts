import { configDefaults, defineConfig } from 'vitest/config'

// The differential test needs generated goldens: `npm run test:diff` (vitest.diff.config.ts).
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], exclude: [...configDefaults.exclude, 'test/differential.test.ts'] },
})
