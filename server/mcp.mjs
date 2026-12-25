// The MCP protocol, independent of transport. Serves both kinds of client:
// - 2026-07-28: no handshake, every request carries its version in `_meta`;
// - 2025-11-25 and earlier: `initialize` first.

import { listTools, runTool, VERSION } from "./tools.mjs";

export const MODERN_VERSIONS = ["2026-07-28"];
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

const SERVER_INFO = { name: "nirnay", version: VERSION };
const CACHE = { ttlMs: 3_600_000, cacheScope: "public" };
const INSTRUCTIONS =
  "Nirnay answers typed yes/no, choice and score questions about an input with probabilities. It does not write text.";

/**
 * Returns a function that takes one JSON-RPC message and resolves to the reply,
 * or to null when none is due (notifications, replies, cancelled requests).
 */
export function createMcp(client, { allowFiles = true } = {}) {
  return async function handle(message, { signal, notify } = {}) {
    const { id, method, params } = message ?? {};
    const fail = (code, text, data) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message: text, data } });

    if (typeof method !== "string") {
      return message?.result !== undefined || message?.error !== undefined ? null : fail(-32600, "Invalid request");
    }
    if (id === undefined) return null;

    const version = params?._meta?.[VERSION_KEY];
    const modern = version !== undefined;
    if (modern) {
      if (!MODERN_VERSIONS.includes(version)) {
        return fail(-32022, "Unsupported protocol version", {
          supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS],
          requested: version,
        });
      }
      if (typeof params._meta["io.modelcontextprotocol/clientCapabilities"] !== "object") {
        return fail(-32602, "Missing _meta io.modelcontextprotocol/clientCapabilities");
      }
    }

    const reply = (result) => ({
      jsonrpc: "2.0",
      id,
      result: modern
        ? { resultType: "complete", ...result, _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO } }
        : result,
    });

    switch (method) {
      case "server/discover":
        return reply({
          supportedVersions: [...MODERN_VERSIONS, ...LEGACY_VERSIONS],
          capabilities: { tools: {} },
          instructions: INSTRUCTIONS,
          ...CACHE,
        });
      case "initialize":
        return reply({
          protocolVersion: LEGACY_VERSIONS.includes(params?.protocolVersion)
            ? params.protocolVersion
            : LEGACY_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      case "ping":
        return reply({});
      case "tools/list": {
        const tools = listTools({ allowFiles }).map((tool) => ({
          ...tool,
          annotations: { readOnlyHint: true, openWorldHint: true },
        }));
        return reply(modern ? { tools, ...CACHE } : { tools });
      }
      case "tools/call": {
        const name = params?.name;
        if (!listTools().some((tool) => tool.name === name)) return fail(-32602, `Unknown tool: ${name}`);
        const progressToken = params._meta?.progressToken;
        const onProgress =
          progressToken === undefined || !notify
            ? undefined
            : (progress, total) =>
                notify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress, total } });
        try {
          const output = await runTool(client, name, params.arguments ?? {}, { signal, onProgress, allowFiles });
          return reply({ content: [{ type: "text", text: JSON.stringify(output) }], isError: false });
        } catch (error) {
          if (signal?.aborted) return null;
          return reply({ content: [{ type: "text", text: error.message }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${method}`);
    }
  };
}
