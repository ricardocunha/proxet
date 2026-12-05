// Review-only setup: point src/db at a real Postgres (node-postgres pool,
// max 10, as in production). src/db/index.ts lets TEST_MODE win over
// DATABASE_URL, so TEST_MODE must stay unset here.
const url = process.env.REVIEW_DATABASE_URL;
if (!url) throw new Error("REVIEW_DATABASE_URL must be set");
delete process.env.TEST_MODE;
process.env.DATABASE_URL = url;
