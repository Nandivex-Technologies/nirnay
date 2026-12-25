#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "../server/decisions.mjs";
import { createHttpServer, isLoopback } from "../server/http.mjs";
import { runTool, toolDefinitions, TOOL_FORMATS, VERSION } from "../server/tools.mjs";

const HELP = `NandiVex Nirnay ${VERSION} - yes/no, choice and score decisions (Google Gemini Decision 2)

  nirnay                          MCP server over stdio (same as: nirnay mcp)
  nirnay serve                    HTTP server: /mcp, /v1/decide, /v1/decide_batch, /openapi.json
      --port 8787  --host 127.0.0.1  --allow-files
  nirnay decide request.json      One request; prints the answers as JSON
  nirnay decide -                 Read the request from stdin
  nirnay decide --input "text" --questions questions.json [--file shot.png]
  nirnay batch request.json       Many items: {"items": [...], "questions": {...}}
  nirnay tools --format openai    Function-calling definitions (${TOOL_FORMATS.join(", ")})

Needs GEMINI_API_KEY. NIRNAY_TOKEN protects the HTTP server.
`;

/** Reads JSON from a file, or from stdin for "-". PowerShell pipes may add a byte order mark. */
function readJson(source) {
  const text = readFileSync(source === "-" ? 0 : source, "utf8");
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

const toAbsolute = (value) =>
  Array.isArray(value?.files) ? { ...value, files: value.files.map((path) => resolve(path)) } : value;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      port: { type: "string", default: "8787" },
      host: { type: "string", default: "127.0.0.1" },
      "allow-files": { type: "boolean", default: false },
      input: { type: "string" },
      questions: { type: "string" },
      file: { type: "string", multiple: true },
      format: { type: "string", default: "openai" },
    },
  });
  const [command = "mcp", source] = positionals;

  if (values.help || command === "help") return process.stdout.write(HELP);
  if (values.version) return process.stdout.write(`${VERSION}\n`);

  if (command === "mcp") return import("../server/index.mjs");

  if (command === "tools") {
    return process.stdout.write(`${JSON.stringify(toolDefinitions(values.format), null, 2)}\n`);
  }

  if (command === "serve") {
    const token = process.env.NIRNAY_TOKEN?.trim() ?? "";
    if (!isLoopback(values.host) && !token) {
      throw new Error("Set NIRNAY_TOKEN before listening on a network address.");
    }
    const allowedOrigins = (process.env.NIRNAY_ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
    const server = createHttpServer({ token, allowFiles: values["allow-files"], allowedOrigins });
    await new Promise((done, failed) => server.once("error", failed).listen(Number(values.port), values.host, done));
    const host = values.host.includes(":") ? `[${values.host}]` : values.host;
    process.stderr.write(
      `Nirnay ${VERSION} on http://${host}:${server.address().port} (MCP: /mcp, REST: /v1, spec: /openapi.json)\n`,
    );
    return undefined;
  }

  if (command === "decide" || command === "batch") {
    let request;
    if (values.questions) {
      request = { input: values.input, files: values.file, questions: readJson(values.questions) };
    } else {
      if (!source && process.stdin.isTTY) throw new Error("Give a request file, or - to read stdin. See: nirnay --help");
      request = readJson(source ?? "-");
    }
    request = toAbsolute(request);
    if (Array.isArray(request.items)) request = { ...request, items: request.items.map(toAbsolute) };
    const output = await runTool(createClient(), command === "batch" ? "decide_batch" : "decide", request);
    return process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  }

  throw new Error(`Unknown command: ${command}. See: nirnay --help`);
}

main().catch((error) => {
  process.stderr.write(`nirnay: ${error.message}\n`);
  process.exitCode = 1;
});
