import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";

// Review-only fake of the Python budget engine on 127.0.0.1:<port>.
// "ok": answers POST /v1/evaluate with the real rules (signed expenses summed
// per category, rolled up to ancestors). "hang": accepts the connection and
// never answers. Counts calls and request body bytes.

export type FakeMode = "ok" | "hang";

interface Req {
  month: string;
  categories: { id: string; parent_id: string | null }[];
  budgets: { id: string; category_id: string; limit_minor: number }[];
  transactions: { category_id: string | null; amount_minor: number; date: string }[];
  notified_budget_ids: string[];
}

function evaluate(req: Req) {
  const parent = new Map(req.categories.map((c) => [c.id, c.parent_id]));
  const totals = new Map<string, number>();
  for (const t of req.transactions) {
    if (t.amount_minor >= 0 || !t.category_id || !parent.has(t.category_id)) continue;
    const seen = new Set<string>();
    let cur: string | null | undefined = t.category_id;
    while (cur != null && parent.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      totals.set(cur, (totals.get(cur) ?? 0) - t.amount_minor);
      cur = parent.get(cur);
    }
  }
  const notified = new Set(req.notified_budget_ids);
  return {
    contract_version: 1,
    month: req.month,
    results: req.budgets.map((b) => {
      const spent = totals.get(b.category_id) ?? 0;
      const over = spent > b.limit_minor;
      return {
        budget_id: b.id,
        limit_minor: b.limit_minor,
        spent_minor: spent,
        remaining_minor: b.limit_minor - spent,
        status: over ? "over" : "within",
        notify: over && !notified.has(b.id),
      };
    }),
  };
}

export interface FakeEngine {
  mode: FakeMode;
  calls: number;
  bodyBytes: number[];
  close(): Promise<void>;
}

export async function startFakeEngine(port: number, mode: FakeMode = "ok"): Promise<FakeEngine> {
  const sockets = new Set<Socket>();
  const state = { mode, calls: 0, bodyBytes: [] as number[] };
  const server: Server = createServer((request, response) => {
    if (state.mode === "hang") return; // accept, read nothing, never answer
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      state.calls++;
      const body = Buffer.concat(chunks);
      state.bodyBytes.push(body.length);
      const out = JSON.stringify(evaluate(JSON.parse(body.toString("utf8")) as Req));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(out);
    });
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return Object.assign(state, {
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  }) as FakeEngine;
}
