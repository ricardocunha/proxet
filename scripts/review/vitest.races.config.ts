// Review-only Vitest config for the race tests.
//   REVIEW_DB=pg  -> real Postgres at REVIEW_DATABASE_URL (tests/review/pg-setup.ts)
//   otherwise     -> in-memory PGlite (tests/setup.ts), one statement at a time
// The file name does not match the main include pattern, so `pnpm run test`
// never picks it up.
import base from "../../vite.config.ts";

const usePg = process.env.REVIEW_DB === "pg";

export default {
  ...base,
  test: {
    include: ["tests/review/races.review.ts"],
    environment: "node",
    globals: true,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    setupFiles: [usePg ? "./tests/review/pg-setup.ts" : "./tests/setup.ts"],
  },
};
