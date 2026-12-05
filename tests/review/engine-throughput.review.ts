// Scenario 11: throughput of the real engine (one uvicorn process) under N
// concurrent evaluate calls made through the app's client (evaluateBudgets,
// 2 s timeout). Two request sizes: a typical month (300 rows) and the
// 20,000-row month. Needs REVIEW_ENGINE_URL.
// Run: REVIEW_ENGINE_URL=http://127.0.0.1:8094 \
//      pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/engine-throughput.review.ts
import { expect, it } from "vitest";
import { evaluateBudgets, type EngineRequest } from "../../src/server/budget-engine.server.ts";

const ENGINE = process.env.REVIEW_ENGINE_URL;
const out = (s: string) => process.stderr.write(`>> ${s}\n`);

function request(rows: number): EngineRequest {
  return {
    contract_version: 1,
    month: "2026-12",
    categories: Array.from({ length: 40 }, (_, i) => ({
      id: `c-${i + 1}`,
      parent_id: i >= 10 ? `c-${(i % 10) + 1}` : null,
    })),
    budgets: Array.from({ length: 20 }, (_, i) => ({
      id: `b-${i + 1}`,
      category_id: `c-${i + 1}`,
      limit_minor: 5_000_000,
    })),
    transactions: Array.from({ length: rows }, (_, g) => ({
      category_id: `c-${(g % 40) + 1}`,
      amount_minor: g % 10 === 0 ? 250_000 : -((g % 9000) + 100),
      date: `2026-12-${String((g % 31) + 1).padStart(2, "0")}`,
    })),
    notified_budget_ids: [],
  };
}

async function burst(req: EngineRequest, n: number) {
  const lat: number[] = [];
  const t0 = performance.now();
  const results = await Promise.all(
    Array.from({ length: n }, async () => {
      const t = performance.now();
      const r = await evaluateBudgets(req, { baseUrl: ENGINE });
      lat.push(performance.now() - t);
      return r.ok;
    }),
  );
  const wall = performance.now() - t0;
  lat.sort((a, b) => a - b);
  const ok = results.filter(Boolean).length;
  return {
    n,
    ok,
    failed: n - ok,
    wallMs: Math.round(wall),
    okPerSec: +(ok / (wall / 1000)).toFixed(1),
    p50: Math.round(lat[Math.floor(n / 2)]),
    max: Math.round(lat[n - 1]),
  };
}

it.skipIf(!ENGINE)(
  "N concurrent evaluate calls: throughput and failures at the 2 s client timeout",
  async () => {
    const table: Record<string, unknown[]> = {};
    for (const rows of [300, 20_000]) {
      const req = request(rows);
      await burst(req, 4); // warm-up
      table[`${rows} rows (${Buffer.byteLength(JSON.stringify(req))} B)`] = [];
      for (const n of [1, 8, 32, 128]) {
        // 3 trials per N, alternating sizes would mix queues; keep the median trial by wall time
        const trials = [];
        for (let k = 0; k < 3; k++) trials.push(await burst(req, n));
        trials.sort((a, b) => a.wallMs - b.wallMs);
        table[`${rows} rows (${Buffer.byteLength(JSON.stringify(req))} B)`].push({
          ...trials[1],
          trialsWallMs: trials.map((t) => t.wallMs),
        });
      }
    }
    for (const [k, v] of Object.entries(table))
      out(`scenario11 ${k}\n${v.map((r) => "   " + JSON.stringify(r)).join("\n")}`);
    expect(Object.keys(table)).toHaveLength(2);
  },
  600_000,
);
