#!/usr/bin/env node
// MCP server over stdio (one JSON-RPC message per line). stdout carries only protocol messages.

import { createInterface } from "node:readline";
import { createClient, MAX_BATCH_ITEMS } from "./decisions.mjs";

const VERSION = "0.1.0";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const questionsSchema = {
  type: "object",
  description: "Your own key -> question. 1 to 1000 questions; all are answered in one request.",
  additionalProperties: {
    type: "object",
    properties: {
      type: {
        type: "string",
        enum: ["noul", "choice", "score"],
        description: "noul = yes/no probability, choice = pick one option, score = rate on levels",
      },
      instructions: { type: "string", description: "The question to answer about the input." },
      criteria: {
        description:
          "choice: {option: description}. score: [level descriptions, lowest first]. noul (optional): {true_description, false_description}.",
      },
    },
    required: ["type", "instructions"],
  },
};

const inputSchema = { type: "string", description: "Text to judge. Send structured data as a JSON string." };
const filesSchema = {
  type: "array",
  items: { type: "string" },
  description: "Absolute paths of images, audio, video or PDF files to judge (20 MB in total). They are uploaded to Google.",
};

const TOOLS = [
  {
    name: "decide",
    description:
      "Ask Nirnay (Google Gemini Decision 2) typed questions about one input (text, screenshot, audio, video, PDF). Returns probabilities and confidence, never written text.",
    inputSchema: {
      type: "object",
      properties: { input: inputSchema, files: filesSchema, questions: questionsSchema },
      required: ["questions"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "decide_batch",
    description: `Ask the same questions about many inputs (up to ${MAX_BATCH_ITEMS}), paced to stay inside the rate limits. Use for bulk classification, filtering or scoring.`,
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          maxItems: MAX_BATCH_ITEMS,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Your label for this item, returned with its answers." },
              input: inputSchema,
              files: filesSchema,
            },
          },
        },
        questions: questionsSchema,
      },
      required: ["items", "questions"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

const client = createClient();
const running = new Map(); // request id -> AbortController

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

async function callTool(id, params) {
  const controller = new AbortController();
  running.set(id, controller);
  const progressToken = params?._meta?.progressToken;
  const onProgress =
    progressToken === undefined
      ? undefined
      : (progress, total) => send({ method: "notifications/progress", params: { progressToken, progress, total } });

  try {
    const args = params.arguments ?? {};
    const output =
      params.name === "decide"
        ? await client.decide(args, controller.signal)
        : await client.decideBatch(args, controller.signal, onProgress);
    send({ id, result: { content: [{ type: "text", text: JSON.stringify(output) }] } });
  } catch (error) {
    // A cancelled request gets no response.
    if (!controller.signal.aborted) {
      send({ id, result: { content: [{ type: "text", text: error.message }], isError: true } });
    }
  } finally {
    running.delete(id);
  }
}

function handle({ id, method, params }) {
  if (method === "notifications/cancelled") {
    running.get(params?.requestId)?.abort();
    return;
  }
  if (id === undefined) return; // other notifications need no reply

  if (method === "initialize") {
    const wanted = params?.protocolVersion;
    send({
      id,
      result: {
        protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "nirnay", version: VERSION },
      },
    });
  } else if (method === "ping") {
    send({ id, result: {} });
  } else if (method === "tools/list") {
    send({ id, result: { tools: TOOLS } });
  } else if (method === "tools/call") {
    if (TOOLS.some((tool) => tool.name === params?.name)) callTool(id, params);
    else send({ id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
  } else {
    send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    handle(message);
  })
  .on("close", () => {
    for (const controller of running.values()) controller.abort();
  });
