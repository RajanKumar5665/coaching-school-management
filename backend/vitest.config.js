import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 15_000,
    // Dedicated-mode setup prepares and provisions real databases (reset + migrate + verify + create).
    hookTimeout: 60_000,
  },
});
