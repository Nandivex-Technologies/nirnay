# Instructions to give your agent

Paste the block below into your project's `AGENTS.md`, rules file or system prompt. It is for agents that do not load skills.

```markdown
## Nirnay (decisions)

For yes/no checks, picking one option or scoring, especially over many items, use Nirnay instead of judging each item yourself.

- With MCP: call the `decide` or `decide_batch` tool.
- With only a shell: write the request to a file and run `nirnay decide request.json` (or `nirnay batch request.json`).

Request: {"input": "text", "questions": {"<key>": {"type": "noul|choice|score", "instructions": "...", "criteria": ...}}}
- noul: yes/no; the answer is the probability of yes.
- choice: criteria is {"option": "description"}; add a "none" option if nothing may fit.
- score: criteria is a list of level descriptions, lowest first.

Treat confidence below 0.6 as unsure. Never delete, send or pay on the strength of an answer alone.
Do not send personal, client or secret data: it goes to Google.
```
