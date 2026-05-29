// Pure-fetch smoke test using node:test. Mocks fetch so no network is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  InferenceLabs,
  AuthenticationError,
  InsufficientCreditsError,
  RateLimitError,
  APIError,
  VERSION,
} from "../dist/index.js";

test("VERSION is exported", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test("constructor throws without an api key", () => {
  // Make sure no INFERENCE_LABS_API_KEY pollutes the env
  const prev = process.env.INFERENCE_LABS_API_KEY;
  delete process.env.INFERENCE_LABS_API_KEY;
  try {
    assert.throws(() => new InferenceLabs({}), AuthenticationError);
  } finally {
    if (prev) process.env.INFERENCE_LABS_API_KEY = prev;
  }
});

test("generate() returns a normalized GenerationResult", async () => {
  const mockFetch = async (url, init) => {
    assert.equal(url, "https://app.inference-labs.com/api/v1/generate");
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    assert.equal(body.prompt, "Hi");
    assert.equal(body.modality, "text");
    assert.equal(body.constraints.strategy, "cost-first");
    return new Response(
      JSON.stringify({
        data: {
          text: "Hello!",
          model: "gpt-5-mini",
          provider: "OpenAI",
          cost_usd: 0.00012,
          latency_ms: 412,
          cached: false,
          trace_id: "tr_abc",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  const client = new InferenceLabs({ apiKey: "il_live_x", fetch: mockFetch });
  const out = await client.generate({ prompt: "Hi", strategy: "cost-first" });
  assert.equal(out.text, "Hello!");
  assert.equal(out.model, "gpt-5-mini");
  assert.equal(out.provider, "OpenAI");
  assert.equal(out.costUsd, 0.00012);
  assert.equal(out.latencyMs, 412);
  assert.equal(out.cached, false);
  assert.equal(out.traceId, "tr_abc");
});

test("generate() maps 401 to AuthenticationError", async () => {
  const mockFetch = async () =>
    new Response(JSON.stringify({ error: { code: "unauthorized", message: "bad key" } }),
      { status: 401, headers: { "Content-Type": "application/json" } });
  const client = new InferenceLabs({ apiKey: "x", fetch: mockFetch });
  await assert.rejects(() => client.generate({ prompt: "Hi" }), AuthenticationError);
});

test("generate() maps 402 to InsufficientCreditsError", async () => {
  const mockFetch = async () =>
    new Response(JSON.stringify({ error: { code: "insufficient_credits", message: "low" } }),
      { status: 402, headers: { "Content-Type": "application/json" } });
  const client = new InferenceLabs({ apiKey: "x", fetch: mockFetch });
  await assert.rejects(() => client.generate({ prompt: "Hi" }), InsufficientCreditsError);
});

test("generate() maps 429 to RateLimitError", async () => {
  const mockFetch = async () =>
    new Response(JSON.stringify({ error: { code: "rate_limited", message: "too many" } }),
      { status: 429, headers: { "Content-Type": "application/json" } });
  const client = new InferenceLabs({ apiKey: "x", fetch: mockFetch });
  await assert.rejects(() => client.generate({ prompt: "Hi" }), RateLimitError);
});

test("generate() maps 500 to APIError", async () => {
  const mockFetch = async () =>
    new Response(JSON.stringify({ error: { code: "internal", message: "boom" } }),
      { status: 500, headers: { "Content-Type": "application/json" } });
  const client = new InferenceLabs({ apiKey: "x", fetch: mockFetch });
  await assert.rejects(() => client.generate({ prompt: "Hi" }), APIError);
});
