# Connecting Nirnay to an agent

Every route needs Node 20.3 or later and `GEMINI_API_KEY`. The package is [`nirnay` on npm](https://www.npmjs.com/package/nirnay).

Pick the first one your agent supports:

1. [MCP over stdio](#mcp-over-stdio-most-agents): the agent starts Nirnay itself.
2. [MCP over HTTP](#http-server): the agent connects to a URL.
3. [REST / OpenAPI](#rest-api-and-openapi): no-code tools and other languages.
4. [Function calling](#function-calling-in-your-own-agent): you write the agent.
5. [Command line](#command-line): the agent can only run shell commands.

"Checked" below means the format was compared with the vendor's documentation on 25 December 2026. Only Claude Code was run end to end with a real agent.

## MCP over stdio (most agents)

The server command is:

```
npx -y nirnay
```

The standard config, which most MCP clients accept:

```json
{
  "mcpServers": {
    "nirnay": {
      "command": "npx",
      "args": ["-y", "nirnay"],
      "env": { "GEMINI_API_KEY": "your-key" }
    }
  }
}
```

**If `npx` fails to start** (common on Windows, where some clients need `"command": "cmd", "args": ["/c", "npx", ...]`), clone the repo and point at the file instead:

```json
{ "command": "node", "args": ["C:/path/to/nirnay/server/index.mjs"] }
```

### Claude Code

```
/plugin marketplace add Nandivex-Technologies/nirnay
/plugin install nirnay@nandivex
```

This also installs the `/nirnay:decide` skill.

Claude Code does not update this plugin by itself, and until the marketplace is refreshed it reports the old version as the latest. To update, run these in a terminal, then restart Claude Code (they need the Claude Code command line, `claude`):

```
claude plugin marketplace update nandivex
claude plugin update nirnay@nandivex
```

To update automatically, run `/plugin` in Claude Code, open the Marketplaces tab, choose `nandivex` and turn auto-update on.

### Claude Desktop (checked)

Add the standard config to `claude_desktop_config.json`, then quit Claude Desktop completely and reopen it.

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

### OpenAI Codex (checked)

```powershell
codex mcp add nirnay -- npx -y nirnay
```

This command alone is not enough: Codex does not give a server your environment variables unless you name them, so every question would fail with a missing key. Open `~/.codex/config.toml` (on Windows, `.codex\config.toml` in your user folder) and add the `env_vars` line below, or write the whole entry there yourself:

```toml
[mcp_servers.nirnay]
command = "npx"
args = ["-y", "nirnay"]
env_vars = ["GEMINI_API_KEY"]
```

For the skill, copy `skills/decide` into `~/.agents/skills/`.

### Gemini CLI (checked)

```powershell
gemini extensions install https://github.com/Nandivex-Technologies/nirnay
```

It asks for the API key and includes the skill. Google has moved free users from Gemini CLI to Antigravity CLI; for Antigravity, use the standard config.

### GitHub Copilot and VS Code (checked)

In `.mcp.json` at the project root, or `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "nirnay": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "nirnay"],
      "env": { "GEMINI_API_KEY": "${GEMINI_API_KEY}" },
      "tools": ["*"]
    }
  }
}
```

### Cursor, Windsurf, Cline, Zed and others

Use the standard config in the client's MCP settings. These were not checked against their current documentation.

## HTTP server

One running server can serve several agents, and they then share one rate limiter.

```powershell
npx -y nirnay serve --port 8787
```

| URL | Use |
|---|---|
| `http://127.0.0.1:8787/mcp` | MCP (Streamable HTTP) |
| `http://127.0.0.1:8787/v1/decide` | REST |
| `http://127.0.0.1:8787/v1/decide_batch` | REST |
| `http://127.0.0.1:8787/openapi.json` | OpenAPI 3.1 description |
| `http://127.0.0.1:8787/health` | Status |

Codex, for example:

```toml
[mcp_servers.nirnay]
url = "http://127.0.0.1:8787/mcp"
```

### Security

- It listens only on this machine by default.
- To listen on a network you must set `NIRNAY_TOKEN`; clients send `Authorization: Bearer <token>`. It speaks plain HTTP, so put it behind an HTTPS proxy before exposing it.
- Local `files` paths are refused over HTTP, so callers cannot read your disk. Send `attachments` (`{"mime_type": "image/png", "data": "<base64>"}`). `--allow-files` turns paths on.
- Browser pages from other sites are refused. Add trusted origins with `NIRNAY_ALLOWED_ORIGINS` (comma separated).

## REST API and OpenAPI

```powershell
Invoke-RestMethod http://127.0.0.1:8787/v1/decide -Method Post -ContentType application/json -Body '{"input":"Server is down","questions":{"urgent":{"type":"noul","instructions":"Is this urgent?"}}}'
```

Tools that import OpenAPI (n8n, Dify and similar) can use `/openapi.json`. A cloud service cannot reach `127.0.0.1`; it needs the server hosted with HTTPS and a token. A Python example is in [`examples/rest_agent.py`](../examples/rest_agent.py).

## Function calling in your own agent

Get the tool definitions for your model API:

```powershell
npx -y nirnay tools --format openai
```

Formats: `openai` (Chat Completions, and most compatible APIs), `openai-responses`, `anthropic`, `gemini`.

In JavaScript (`npm install nirnay`):

```js
import { createClient, runTool, toolDefinitions } from "nirnay";

const nirnay = createClient();
const tools = toolDefinitions("openai"); // pass to your model

// when the model calls a tool:
const output = await runTool(nirnay, call.name, JSON.parse(call.arguments), { allowFiles: false });
```

Keep `allowFiles: false` unless the model is allowed to read local files. LangChain, CrewAI and similar frameworks can also use Nirnay through their MCP adapters.

## Command line

```powershell
npm install -g nirnay
```

```powershell
nirnay decide request.json
```

```powershell
nirnay batch request.json
```

`nirnay decide -` reads the request from stdin. Give the agent the text in [agent-instructions.md](agent-instructions.md).
