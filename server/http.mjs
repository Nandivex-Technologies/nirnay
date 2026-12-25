// HTTP server: MCP (Streamable HTTP) at /mcp, a plain REST API at /v1, and its OpenAPI description.

import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "./decisions.mjs";
import { createMcp, VERSION_KEY, MODERN_VERSIONS } from "./mcp.mjs";
import { listTools, runTool, VERSION } from "./tools.mjs";

const MAX_BODY_BYTES = 30 * 1024 * 1024; // 20 MB of files is about 27 MB as base64
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export const isLoopback = (host) => LOOPBACK.has(host);

export function openApi({ allowFiles = false, secured = false } = {}) {
  const operation = (tool) => ({
    post: {
      operationId: tool.name,
      summary: tool.description,
      requestBody: { required: true, content: { "application/json": { schema: tool.inputSchema } } },
      responses: {
        200: { description: "Answers", content: { "application/json": { schema: { type: "object" } } } },
        400: { description: "Bad request" },
        429: { description: "Rate limit reached" },
      },
    },
  });
  return {
    openapi: "3.1.0",
    info: { title: "NandiVex Nirnay", version: VERSION, description: "Powered by Google Gemini Decision 2." },
    paths: Object.fromEntries(listTools({ allowFiles }).map((tool) => [`/v1/${tool.name}`, operation(tool)])),
    ...(secured
      ? { components: { securitySchemes: { token: { type: "http", scheme: "bearer" } } }, security: [{ token: [] }] }
      : {}),
  };
}

const hostname = (value) => {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
};

const digest = (value) => createHash("sha256").update(value).digest();

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request is too large."), { httpStatus: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Body is not valid JSON."), { httpStatus: 400, parse: true });
  }
}

/** Mcp-Name may arrive as =?base64?...?= when the value is not plain ASCII. */
function decodeHeader(value) {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? "");
  return encoded ? Buffer.from(encoded[1], "base64").toString("utf8") : value;
}

function headerProblem(headers, message) {
  const version = message.params?._meta?.[VERSION_KEY];
  const declared = headers["mcp-protocol-version"];
  if (version === undefined) {
    return MODERN_VERSIONS.includes(declared) ? "MCP-Protocol-Version header has no matching _meta." : null;
  }
  if (declared !== version) return "MCP-Protocol-Version header does not match the body.";
  if (headers["mcp-method"] !== message.method) return "Mcp-Method header does not match the body.";
  if (message.method === "tools/call" && decodeHeader(headers["mcp-name"]) !== message.params?.name) {
    return "Mcp-Name header does not match the body.";
  }
  return null;
}

export function createHttpServer({
  client = createClient(),
  token = "",
  allowFiles = false,
  allowedOrigins = [],
} = {}) {
  const mcp = createMcp(client, { allowFiles });

  function send(response, status, body) {
    if (response.writableEnded || response.destroyed) return;
    if (body === undefined) {
      response.writeHead(status).end();
      return;
    }
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  }

  async function route(request, response) {
    const { pathname } = new URL(request.url, "http://localhost");
    const { headers, method } = request;

    // Stops web pages from using this server through the user's browser.
    const { origin } = headers;
    if (origin && !isLoopback(hostname(origin)) && !allowedOrigins.includes(origin)) {
      return send(response, 403, { error: { message: "Origin not allowed." } });
    }
    // Without a token, also refuse other host names that resolve to this machine (DNS rebinding).
    if (!token && !isLoopback(hostname(`http://${headers.host}`))) {
      return send(response, 403, { error: { message: "Host not allowed." } });
    }

    if (method === "GET" && pathname === "/health") {
      return send(response, 200, { ok: true, version: VERSION, key: Boolean(client.config?.apiKey) });
    }
    if (method === "GET" && pathname === "/openapi.json") {
      return send(response, 200, openApi({ allowFiles, secured: Boolean(token) }));
    }

    if (token && !timingSafeEqual(digest(headers.authorization ?? ""), digest(`Bearer ${token}`))) {
      return send(response, 401, { error: { message: "Missing or wrong bearer token." } });
    }

    const rest = /^\/v1\/(decide|decide_batch)$/.exec(pathname);
    if (!rest && pathname !== "/mcp") return send(response, 404, { error: { message: "Not found." } });
    if (method !== "POST") return send(response, 405, { error: { message: "Use POST." } });
    if (!/^application\/json\b/i.test(headers["content-type"] ?? "")) {
      return send(response, 415, { error: { message: "Content-Type must be application/json." } });
    }

    const controller = new AbortController();
    response.on("close", () => {
      if (!response.writableEnded) controller.abort();
    });

    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      const code = error.parse ? -32700 : -32600;
      return send(response, error.httpStatus ?? 400, {
        jsonrpc: rest ? undefined : "2.0",
        id: rest ? undefined : null,
        error: { code, message: error.message },
      });
    }

    if (rest) {
      try {
        const output = await runTool(client, rest[1], body, { signal: controller.signal, allowFiles });
        return send(response, 200, output);
      } catch (error) {
        return send(response, error.httpStatus ?? 500, { error: { message: error.message } });
      }
    }

    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return send(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
    }
    const problem = typeof body.method === "string" && body.id !== undefined ? headerProblem(headers, body) : null;
    if (problem) {
      return send(response, 400, { jsonrpc: "2.0", id: body.id, error: { code: -32020, message: problem } });
    }

    const reply = await mcp(body, { signal: controller.signal });
    if (!reply) return send(response, 202);
    const modern = body.params?._meta?.[VERSION_KEY] !== undefined;
    const code = reply.error?.code;
    const status = [-32022, -32602, -32600].includes(code) ? 400 : code === -32601 && modern ? 404 : 200;
    return send(response, status, reply);
  }

  return createServer((request, response) => {
    route(request, response).catch((error) => {
      process.stderr.write(`nirnay: ${error.stack ?? error}\n`);
      send(response, 500, { error: { message: "Internal error." } });
    });
  });
}
