import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: "./tests",
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/e2e/**", "node_modules/**", ".next/**"],
    fileParallelism: false,
  },
});
