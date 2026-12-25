---
name: decide
description: Use Nirnay (Gemini Decision 2) for many small judgments - classify, filter, route, tag or score a list of items, ask yes/no questions about text, or check a screenshot, audio, video or PDF. Not for writing text, code or explanations.
---

# Nirnay

Nirnay is NandiVex's plugin for Google's Gemini Decision 2. The `decide` and `decide_batch` tools ask a small, fast model typed questions. It answers with probabilities and a confidence, never with written text.

If those tools are not available but a shell is, write the request to a JSON file and run `nirnay decide request.json` (or `nirnay batch request.json`).

## When to use it

- The same judgment over many items: triage issues, tag log lines, filter search results, score replies. Use `decide_batch`.
- A quick second check: "does this screenshot show an error dialog?", "is this message asking for a refund?".

Do the work yourself when there are only one or two easy items, when the answer needs reasoning across several items (each request sees one input only), or when the data must not leave the machine.

## Writing questions

- `noul` for yes/no. The answer is the probability of yes.
- `choice` to pick one of 2-255 options. Describe every option, and add a `none` option when nothing may fit; the model must otherwise pick something.
- `score` for a scale: list the level descriptions from lowest to highest (2 to 10 levels work best).

Questions are answered independently and cannot see each other, so put everything a question needs in its `instructions` or the input. Ask several questions in one request instead of sending the same input again.

```json
{
  "input": "App crashes when I open settings on Android 14",
  "questions": {
    "kind": {
      "type": "choice",
      "instructions": "What is this report?",
      "criteria": { "bug": "Something is broken", "feature": "A request for something new", "question": "Asks how to do something" }
    },
    "crash": { "type": "noul", "instructions": "Does it describe a crash?" }
  }
}
```

## Reading answers

Treat `confidence` below about 0.6, or a `noul` between 0.4 and 0.6, as unsure: check those yourself or report them as unsure. Never let an answer alone trigger something irreversible (delete, send, pay).

## Limits

The default pacing is the free tier: 200 requests, 50,000 input tokens per minute, and 10,000 requests per day. Token size often runs out first: with 1,000-token inputs that is about 50 requests per minute. Send only the text the question needs.

On the free tier Google may use what you send to improve its products. Do not send personal, client or secret data without the user's agreement.
