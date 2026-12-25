#!/usr/bin/env node
// MCP server over stdio (one JSON-RPC message per line). stdout carries only protocol messages.

import { createInterface } from "node:readline";
import { createClient } from "./decisions.mjs";
import { createMcp } from "./mcp.mjs";

const handle = createMcp(createClient());
const running = new Map(); // request id -> AbortController

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function receive(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  if (message?.method === "notifications/cancelled") {
    running.get(message.params?.requestId)?.abort();
    return;
  }
  const controller = new AbortController();
  if (message?.id !== undefined) running.set(message.id, controller);
  try {
    const response = await handle(message, { signal: controller.signal, notify: send });
    // A cancelled request gets no response.
    if (response && !controller.signal.aborted) send(response);
  } finally {
    running.delete(message?.id);
  }
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (line.trim()) receive(line);
  })
  .on("close", () => {
    for (const controller of running.values()) controller.abort();
  });
