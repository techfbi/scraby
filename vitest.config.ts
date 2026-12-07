import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 20_000,
    // Starting a browser on a fresh CI machine can take a while
    hookTimeout: 60_000,
  },
});
