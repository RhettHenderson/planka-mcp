import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 15000,
    // e2e tests share one fake Planka and run in order.
    sequence: { concurrent: false },
  },
});
