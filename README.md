# NandiVex Nirnay

**Nirnay** (निर्णय, "decision") is a Claude Code plugin by [NandiVex Technologies](https://nandivex.in). It is powered by Google's **Gemini Decision 2**, a model that answers typed questions about an input with probabilities instead of text. Use it to classify, filter, route or score many items, or to check a screenshot, without spending your main model on each one.

It gives Claude two tools and one skill:

| | What it does |
|---|---|
| `decide` | Yes/no, choice and score questions about one text, image, audio, video or PDF |
| `decide_batch` | The same questions over up to 200 items, paced to the rate limits |
| `/nirnay:decide` | Tells Claude when to use the model and how to write good questions |

## Setup

You need Node 20.3 or later and a Gemini API key from [AI Studio](https://aistudio.google.com/apikey).

Set the key as an environment variable, then restart Claude:

```powershell
[Environment]::SetEnvironmentVariable('GEMINI_API_KEY', 'your-key', 'User')
```

Install, inside Claude Code:

```
/plugin marketplace add Nandivex-Technologies/nirnay
/plugin install nirnay@nandivex
```

Or from a terminal:

```powershell
claude plugin marketplace add Nandivex-Technologies/nirnay
```

```powershell
claude plugin install nirnay@nandivex
```

Instead of the environment variable you can set the plugin's **Gemini API key** option (`/plugin configure nirnay@nandivex`), which is kept in Claude Code's credential store.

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

## Other MCP clients

The server is plain MCP over stdio with no dependencies:

```json
{
  "mcpServers": {
    "nirnay": {
      "command": "node",
      "args": ["/path/to/nirnay/server/index.mjs"],
      "env": { "GEMINI_API_KEY": "your-key" }
    }
  }
}
```

Gemini is a trademark of Google LLC. Nirnay is not made or endorsed by Google.

## Development

```powershell
npm test
```

The tests use a fake API and need no key.
