// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_TIMEOUT_MS,
  evaluateBudgets,
  type EngineRequest,
} from "../src/server/budget-engine.server.ts";

// The engine client must turn every failure into "engine unavailable"
// ({ ok: false }) and never throw. fetch is injected, so no network and no
// Python process are involved.

const contractCase = JSON.parse(
  readFileSync(
    join(
      __dirname,
      "..",
      "contracts",
      "budget-engine",
      "v1",
      "cases",
      "parent-and-child-over.json",
    ),
    "utf8",
  ),
) as { request: EngineRequest; response: Record<string, unknown> };

const request = contractCase.request;
const validBody = contractCase.response;

type FetchLike = typeof fetch;

const respondWith =
  (body: string, status = 200): FetchLike =>
  async () =>
    new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    });

const respondJson = (body: unknown, status = 200) =>
  respondWith(JSON.stringify(body), status);

/** A fetch that only settles when its signal aborts. */
const hangingFetch: FetchLike = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });

const evaluate = (fetchImpl: FetchLike, timeoutMs?: number) =>
  evaluateBudgets(request, {
    fetch: fetchImpl,
    baseUrl: "http://engine.test",
    timeoutMs,
  });

describe("budget engine client", () => {
  it("returns the parsed response for a valid 200 body", async () => {
    const result = await evaluate(respondJson(validBody));
    expect(result).toEqual({ ok: true, response: validBody });
  });

  it("POSTs the request as JSON to /v1/evaluate with an abort signal", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const recordingFetch: FetchLike = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify(validBody), { status: 200 });
    };
    await evaluate(recordingFetch);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://engine.test/v1/evaluate");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(request);
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("defaults to a 2000 ms timeout", () => {
    expect(DEFAULT_ENGINE_TIMEOUT_MS).toBe(2000);
  });

  it("is unavailable when fetch rejects", async () => {
    const rejecting: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await evaluate(rejecting)).toEqual({ ok: false });
  });

  it("is unavailable when the engine does not answer before the timeout", async () => {
    const started = Date.now();
    expect(await evaluate(hangingFetch, 50)).toEqual({ ok: false });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("is unavailable on status 500", async () => {
    expect(
      await evaluate(
        respondJson({ error: { code: "internal_error", detail: "x" } }, 500),
      ),
    ).toEqual({ ok: false });
  });

  it("is unavailable on status 422", async () => {
    expect(
      await evaluate(
        respondJson({ error: { code: "invalid_request", detail: "x" } }, 422),
      ),
    ).toEqual({ ok: false });
  });

  it("is unavailable when the body is not JSON", async () => {
    expect(await evaluate(respondWith("<html>bad gateway</html>"))).toEqual({
      ok: false,
    });
  });

  it("is unavailable when the body is missing results", async () => {
    expect(
      await evaluate(respondJson({ contract_version: 1, month: "2026-12" })),
    ).toEqual({ ok: false });
  });

  it("is unavailable when the response month does not match the request", async () => {
    expect(
      await evaluate(respondJson({ ...validBody, month: "2026-11" })),
    ).toEqual({ ok: false });
  });

  it("is unavailable when the response budget ids do not match the request", async () => {
    const results = validBody.results as { budget_id: string }[];
    const wrongIds = {
      ...validBody,
      results: [results[0], { ...results[1], budget_id: "b-someone-else" }],
    };
    expect(await evaluate(respondJson(wrongIds))).toEqual({ ok: false });

    const missingOne = { ...validBody, results: [results[0]] };
    expect(await evaluate(respondJson(missingOne))).toEqual({ ok: false });
  });
});
