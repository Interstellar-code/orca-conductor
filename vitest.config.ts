import { defineConfig } from "vitest/config";

// Keep the full worker pool while allowing filesystem-heavy integration cases to finish under load.
export default defineConfig({
  test: {
    testTimeout: 30_000,
  },
});
