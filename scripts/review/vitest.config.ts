import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Review-only config: no TanStack Start plugin, so createServerFn(...).handler(fn)
// keeps `fn` and calling the server function runs its handler in-process
// (the input validator is skipped). Lets a test drive confirmImport and
// createTransaction through their real handler bodies with a stubbed session.
const root = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  root,
  resolve: { tsconfigPaths: true },
  test: {
    include: ["tests/review/**/*.review.ts"],
    exclude: ["tests/review/races.review.ts"],
    environment: "node",
    setupFiles: ["./tests/setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
