import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { buildInput, createClient, readConfig, RateLimiter, validateQuestions } from "../server/decisions.mjs";

const config = { apiKey: "test-key", model: "gemini-decision-2", rpm: 200, tpm: 50_000, rpd: 10_000 };
const questions = { urgent: { type: "noul", instructions: "Is it urgent?" } };
const ok = {
  answers: { urgent: { type: "noul", noul: 0.9, confidence: 0.8 } },
  usage: { total_input_tokens: 12 },
};
const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const noWait = async () => {};

test("config ignores an unfilled plugin placeholder", () => {
  const found = readConfig({ NIRNAY_API_KEY: "${user_config.api_key}", GEMINI_API_KEY: "env-key" });
  assert.equal(found.apiKey, "env-key");
  assert.equal(found.rpm, 200);
  assert.equal(readConfig({ NIRNAY_RPM: "4500" }).rpm, 4500);
});

test("bad questions are rejected before any request", () => {
  assert.throws(() => validateQuestions({}), /between 1 and 1000/);
  assert.throws(() => validateQuestions({ "a b": questions.urgent }), /key must be/);
  assert.throws(() => validateQuestions({ q: { type: "choice", instructions: "x", criteria: { only: "" } } }), /2 to 255/);
  assert.throws(() => validateQuestions({ q: { type: "score", instructions: "x", criteria: {} } }), /level descriptions/);
  assert.throws(() => validateQuestions({ q: { type: "bool", instructions: "x" } }), /`type` must be/);
});

test("noul criteria take only true_description and false_description", () => {
  const noul = (criteria) => ({ q: { type: "noul", instructions: "x", criteria } });
  assert.doesNotThrow(() => validateQuestions(noul({})));
  assert.doesNotThrow(() => validateQuestions(noul({ true_description: "a" })));
  assert.doesNotThrow(() => validateQuestions(noul({ true_description: "a", false_description: "b" })));
  assert.throws(() => validateQuestions(noul({ yes: "a", no: "b" })), /true_description/);
  assert.throws(() => validateQuestions(noul({ trueDescription: "a" })), /true_description/);
  assert.throws(() => validateQuestions(noul({ true_description: 1 })), /both strings/);
  assert.throws(() => validateQuestions(noul(["a", "b"])), /true_description/);
});

test("files become content blocks; unknown types are refused", async () => {
  const folder = await mkdtemp(join(tmpdir(), "gd-"));
  try {
    const image = join(folder, "shot.PNG");
    await writeFile(image, "abc");
    const { input } = await buildInput("look", [image]);
    assert.deepEqual(input, [
      { type: "text", text: "look" },
      { type: "image", mime_type: "image/png", data: "YWJj" },
    ]);
    await assert.rejects(buildInput("", [join(folder, ".env")]), /Unsupported file type/);
    await assert.rejects(buildInput("", ["shot.png"]), /must be absolute/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

function fakeClock() {
  const clock = { time: Date.parse("2026-12-25T12:00:00Z"), waited: [] };
  clock.now = () => clock.time;
  clock.wait = async (ms) => {
    clock.waited.push(ms);
    clock.time += ms;
  };
  return clock;
}

test("limiter waits for the request window", async () => {
  const clock = fakeClock();
  const limiter = new RateLimiter({ rpm: 2, tpm: 1000, rpd: 100, now: clock.now, wait: clock.wait });
  await limiter.acquire(1);
  await limiter.acquire(1);
  assert.deepEqual(clock.waited, []);
  await limiter.acquire(1);
  assert.deepEqual(clock.waited, [60_000]);
});

test("limiter waits for the token window and enforces the daily cap", async () => {
  const clock = fakeClock();
  const limiter = new RateLimiter({ rpm: 100, tpm: 1000, rpd: 3, now: clock.now, wait: clock.wait });
  await limiter.acquire(5000); // bigger than the budget, but the window is empty
  await limiter.acquire(600);
  await limiter.acquire(600);
  assert.deepEqual(clock.waited, [60_000, 60_000]);
  await assert.rejects(limiter.acquire(1), /Daily limit/);
});

test("a 429 is retried, honouring retry-after", async () => {
  const waited = [];
  const replies = [reply(429, { error: { message: "slow down" } }, { "retry-after": "3" }), reply(200, ok)];
  const client = createClient({
    config,
    fetch: async (url, options) => {
      assert.equal(options.headers["x-goog-api-key"], "test-key");
      assert.equal(JSON.parse(options.body).model, "gemini-decision-2");
      return replies.shift();
    },
    wait: async (ms) => waited.push(ms),
  });
  const data = await client.decide({ input: "server is down", questions });
  assert.equal(data.answers.urgent.noul, 0.9);
  assert.deepEqual(waited, [3000]);
});

test("a batch keeps going past one bad item", async () => {
  const client = createClient({
    config,
    wait: noWait,
    fetch: async (url, options) =>
      JSON.parse(options.body).input === "blocked" ? reply(400, { error: { message: "blocked" } }) : reply(200, ok),
  });
  const items = [{ id: "a", input: "fine" }, { id: "b", input: "blocked" }, { input: "fine" }];
  const { results, summary } = await client.decideBatch({ items, questions });
  assert.deepEqual(summary, { total: 3, ok: 2, failed: 1, input_tokens: 24 });
  assert.deepEqual(results[0], { id: "a", answers: { urgent: { value: 0.9, confidence: 0.8 } } });
  assert.match(results[1].error, /HTTP 400: blocked/);
  assert.equal(results[2].id, 2);
});

test("a batch stops early on a bad API key", async () => {
  let calls = 0;
  const client = createClient({
    config,
    wait: noWait,
    fetch: async () => {
      calls += 1;
      return reply(400, { error: { message: "API key not valid." } });
    },
  });
  const items = Array.from({ length: 40 }, (_, index) => ({ input: `item ${index}` }));
  const { summary } = await client.decideBatch({ items, questions });
  assert.equal(summary.failed, 40);
  assert.ok(calls <= 8, `sent ${calls} requests`);
});

test("MCP server handshake, tool list and a clear error without a key", async () => {
  const server = spawn(process.execPath, [fileURLToPath(new URL("../server/index.mjs", import.meta.url))], {
    env: { ...process.env, GEMINI_API_KEY: "", NIRNAY_API_KEY: "" },
  });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const ask = async (message) => {
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    return JSON.parse((await lines.next()).value);
  };
  try {
    const hello = await ask({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(hello.result.protocolVersion, "2025-06-18");
    const list = await ask({ id: 2, method: "tools/list" });
    assert.deepEqual(list.result.tools.map((tool) => tool.name), ["decide", "decide_batch"]);
    const call = await ask({ id: 3, method: "tools/call", params: { name: "decide", arguments: { input: "x", questions } } });
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0].text, /No Gemini API key/);
  } finally {
    server.kill();
  }
});
