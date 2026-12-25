import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { buildInput } from "../server/decisions.mjs";
import { createClient, createHttpServer, createMcp, runTool, toolDefinitions, VERSION } from "../server/lib.mjs";

const questions = { urgent: { type: "noul", instructions: "Is it urgent?" } };
const answer = { answers: { urgent: { type: "noul", noul: 0.9, confidence: 0.8 } }, usage: { total_input_tokens: 9 } };
const fakeClient = () =>
  createClient({
    config: { apiKey: "k", model: "gemini-decision-2", rpm: 200, tpm: 50_000, rpd: 10_000 },
    fetch: async () => new Response(JSON.stringify(answer)),
  });

const modernMeta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};
const rpc = (method, params = {}, id = 1) => ({ jsonrpc: "2.0", id, method, params });

test("2026-07-28 clients: discover, list and call without initialize", async () => {
  const mcp = createMcp(fakeClient());
  const found = await mcp(rpc("server/discover", { _meta: modernMeta }));
  assert.equal(found.result.resultType, "complete");
  assert.ok(found.result.supportedVersions.includes("2026-07-28"));
  assert.equal(found.result._meta["io.modelcontextprotocol/serverInfo"].version, VERSION);

  const list = await mcp(rpc("tools/list", { _meta: modernMeta }));
  assert.equal(list.result.tools.length, 2);
  assert.equal(list.result.cacheScope, "public");

  const call = await mcp(rpc("tools/call", { _meta: modernMeta, name: "decide", arguments: { input: "x", questions } }));
  assert.equal(call.result.isError, false);
  assert.match(call.result.content[0].text, /"noul":0.9/);

  const old = await mcp(rpc("tools/list", { _meta: { ...modernMeta, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } }));
  assert.equal(old.error.code, -32022);
  assert.equal(old.error.data.requested, "1900-01-01");
});

test("older clients still get plain initialize-style replies", async () => {
  const mcp = createMcp(fakeClient());
  const hello = await mcp(rpc("initialize", { protocolVersion: "2024-11-05" }));
  assert.equal(hello.result.protocolVersion, "2024-11-05");
  assert.equal(hello.result.resultType, undefined);
  assert.equal(await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("attachments are sent as content blocks and checked", async () => {
  const { input } = await buildInput(undefined, [], [{ mime_type: "image/png", data: "YWJj" }]);
  assert.deepEqual(input, [{ type: "image", mime_type: "image/png", data: "YWJj" }]);
  await assert.rejects(buildInput("x", [], [{ mime_type: "text/html", data: "YWJj" }]), /mime_type must be/);
});

test("function-calling definitions and runTool", async () => {
  assert.equal(toolDefinitions("openai")[0].function.name, "decide");
  assert.equal(toolDefinitions("openai-responses")[0].name, "decide");
  assert.ok(toolDefinitions("anthropic")[1].input_schema.properties.items);
  assert.ok(toolDefinitions("gemini")[0].functionDeclarations[0].parametersJsonSchema);
  assert.throws(() => toolDefinitions("other"), /Unknown format/);
  const output = await runTool(fakeClient(), "decide", { input: "x", questions });
  assert.equal(output.answers.urgent.noul, 0.9);
});

async function withServer(options, run) {
  const server = createHttpServer({ client: fakeClient(), ...options });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  try {
    await run({ base, post });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test("REST API answers, validates and refuses local file paths", () =>
  withServer({}, async ({ base, post }) => {
    const good = await post("/v1/decide", { input: "x", questions });
    assert.equal(good.status, 200);
    assert.equal((await good.json()).answers.urgent.noul, 0.9);

    assert.equal((await post("/v1/decide", { input: "x" })).status, 400);
    assert.equal((await post("/v1/decide", "{nope")).status, 400);
    assert.equal((await post("/v1/decide", { files: ["C:/secret.pdf"], questions })).status, 403);
    const batch = await post("/v1/decide_batch", { items: [{ files: ["/etc/x.pdf"] }], questions });
    assert.equal(batch.status, 403);

    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.equal(spec.openapi, "3.1.0");
    assert.equal(spec.paths["/v1/decide"].post.requestBody.content["application/json"].schema.properties.files, undefined);
  }));

test("MCP over HTTP serves both eras and checks headers", () =>
  withServer({}, async ({ base, post }) => {
    const hello = await post("/mcp", rpc("initialize", { protocolVersion: "2025-06-18" }));
    assert.equal((await hello.json()).result.protocolVersion, "2025-06-18");
    assert.equal((await post("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    assert.equal((await fetch(`${base}/mcp`)).status, 405);

    const message = rpc("tools/call", { _meta: modernMeta, name: "decide", arguments: { input: "x", questions } });
    const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "decide" };
    const call = await post("/mcp", message, headers);
    assert.equal(call.status, 200);
    assert.equal((await call.json()).result.resultType, "complete");

    const wrong = await post("/mcp", message, { ...headers, "mcp-name": "other" });
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json()).error.code, -32020);
  }));

test("HTTP protection: token, origin, host and content type", async () => {
  await withServer({ token: "s3cret" }, async ({ base, post }) => {
    assert.equal((await post("/v1/decide", { input: "x", questions })).status, 401);
    assert.equal((await post("/v1/decide", { input: "x", questions }, { authorization: "Bearer s3cret" })).status, 200);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
  await withServer({}, async ({ base, post }) => {
    const body = { input: "x", questions };
    assert.equal((await post("/v1/decide", body, { origin: "https://evil.example" })).status, 403);
    assert.equal((await post("/v1/decide", body, { "content-type": "text/plain" })).status, 415);
    // fetch will not let us forge Host, so use the raw client.
    const { request } = await import("node:http");
    const status = await new Promise((done) => {
      request(`${base}/health`, { headers: { host: "evil.example" } }, (res) => done(res.statusCode)).end();
    });
    assert.equal(status, 403);
  });
});

test("CLI: version, tool definitions, stdin request and network guard", async () => {
  const bin = fileURLToPath(new URL("../bin/nirnay.mjs", import.meta.url));
  const env = { ...process.env, GEMINI_API_KEY: "", NIRNAY_API_KEY: "", NIRNAY_TOKEN: "" };
  const run = (args, input) => spawnSync(process.execPath, [bin, ...args], { env, input, encoding: "utf8" });

  assert.equal(run(["--version"]).stdout.trim(), VERSION);
  assert.equal(JSON.parse(run(["tools", "--format", "anthropic"]).stdout)[0].name, "decide");
  const noKey = run(["decide", "-"], `\uFEFF${JSON.stringify({ input: "x", questions })}`);
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /No Gemini API key/);
  const open = run(["serve", "--host", "0.0.0.0"]);
  assert.match(open.stderr, /Set NIRNAY_TOKEN/);
  assert.equal(typeof execFile, "function");
});
