import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['*.test.ts', 'unit/*.test.ts'],
    unstubEnvs: true,
    testTimeout: 30000,
  },
})
