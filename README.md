# NandiVex Nirnay

**Nirnay** (निर्णय, "decision") by [NandiVex Technologies](https://nandivex.in) gives any AI agent fast decisions. It is powered by Google's **Gemini Decision 2**, a model that answers typed questions about an input with probabilities instead of text. Use it to classify, filter, route or score many items, or to check a screenshot, without spending your main model on each one.

| Tool | What it does |
|---|---|
| `decide` | Yes/no, choice and score questions about one text, image, audio, video or PDF |
| `decide_batch` | The same questions over up to 200 items, paced to the rate limits |

## Connect your agent

| Your agent | Use |
|---|---|
| Claude Code | Plugin |
| Claude Desktop, Codex, Copilot, Cursor and other MCP clients | MCP over stdio |
| Gemini CLI | Extension |
| Remote or multi-agent setups | MCP over HTTP |
| n8n, Dify, Python, any language | REST API with OpenAPI |
| Your own agent | JavaScript library or function-calling definitions |
| Shell-only agents | `nirnay` command |

**Setup for each one: [docs/integrations.md](docs/integrations.md).**

## Quick start

You need Node 20.3 or later, Git and a Gemini API key from [AI Studio](https://aistudio.google.com/apikey). Set the key, then restart your agent:

```powershell
[Environment]::SetEnvironmentVariable('GEMINI_API_KEY', 'your-key', 'User')
```

Any MCP client:

```json
{ "mcpServers": { "nirnay": { "command": "npx", "args": ["-y", "github:Nandivex-Technologies/nirnay"] } } }
```

Claude Code:

```
/plugin marketplace add Nandivex-Technologies/nirnay
/plugin install nirnay@nandivex
```

## Try it

> Use Nirnay to tag each of these 50 reviews as bug, feature request or praise.

## Limits

| Setting | Default (free tier) | Environment variable |
|---|---|---|
| Requests per minute | 200 | `NIRNAY_RPM` |
| Input tokens per minute | 50,000 | `NIRNAY_TPM` |
| Requests per day | 10,000 | `NIRNAY_RPD` |
| Model | `gemini-decision-2` | `NIRNAY_MODEL` |

- **200 requests a minute is a ceiling, not a promise.** At 50,000 tokens a minute it only holds up to about 250 tokens per request. A screenshot is about 1,100 tokens, so about 45 screenshots a minute.
- Google's limits are per project, not per key. This server paces only its own requests; if another app or a second Claude session shares the project, the extra `429` errors are retried.
- On a paid tier, raise the variables to your own limits. Check them on the [rate limits page](https://aistudio.google.com/docs/rate-limits), since Google changes them.

## Privacy and safety

- Inputs and files you pass are sent to Google. On the free tier Google may use them to improve its products, so do not send personal, client or secret data there.
- Only image, audio, video and PDF files can be attached, up to 20 MB per request.
- Answers are probabilities and can be wrong. Do not let one alone trigger deleting, sending or paying.
- The API is in `v1beta` and may change.

Gemini is a trademark of Google LLC. Nirnay is not made or endorsed by Google.

## Development

```powershell
npm test
```

The tests use a fake API and need no key.
