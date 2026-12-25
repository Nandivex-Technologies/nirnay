// Client for Google's Gemini Decisions API: input checks, rate limiting and retries.
// No dependencies; needs Node 18 or later.

import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";

export const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";

// Free tier limits for gemini-decision-2. Limits apply per Google project, not per key.
export const DEFAULTS = { model: "gemini-decision-2", rpm: 200, tpm: 50_000, rpd: 10_000 };

export const MAX_BATCH_ITEMS = 200;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const BATCH_CONCURRENCY = 8;
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 60_000;

// extension -> [content block type, MIME type, rough token cost until the API reports the real one]
const FILE_TYPES = {
  ".png": ["image", "image/png", 1100],
  ".jpg": ["image", "image/jpeg", 1100],
  ".jpeg": ["image", "image/jpeg", 1100],
  ".webp": ["image", "image/webp", 1100],
  ".mp3": ["audio", "audio/mp3", 2000],
  ".wav": ["audio", "audio/wav", 2000],
  ".ogg": ["audio", "audio/ogg", 2000],
  ".mp4": ["video", "video/mp4", 5000],
  ".webm": ["video", "video/webm", 5000],
  ".pdf": ["document", "application/pdf", 3000],
};

export class DecisionError extends Error {
  constructor(message, { status, fatal = false } = {}) {
    super(message);
    this.name = "DecisionError";
    this.status = status;
    // A fatal error would fail every other request too, so a batch stops on it.
    this.fatal = fatal;
  }
}

export function readConfig(env = process.env) {
  // An unset plugin option can arrive as its own "${...}" placeholder.
  const clean = (value) => (value && !value.startsWith("${") ? value.trim() : "");
  const positive = (value, fallback) => {
    const number = Number(clean(value));
    return Number.isInteger(number) && number > 0 ? number : fallback;
  };
  return {
    apiKey: clean(env.GEMINI_DECISIONS_API_KEY) || clean(env.GEMINI_API_KEY),
    model: clean(env.GEMINI_DECISIONS_MODEL) || DEFAULTS.model,
    rpm: positive(env.GEMINI_DECISIONS_RPM, DEFAULTS.rpm),
    tpm: positive(env.GEMINI_DECISIONS_TPM, DEFAULTS.tpm),
    rpd: positive(env.GEMINI_DECISIONS_RPD, DEFAULTS.rpd),
  };
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";

export function validateQuestions(questions) {
  if (!isPlainObject(questions)) throw new DecisionError("`questions` must be an object of key -> question.");
  const entries = Object.entries(questions);
  if (entries.length < 1 || entries.length > 1000) throw new DecisionError("Ask between 1 and 1000 questions.");

  for (const [key, question] of entries) {
    const fail = (why) => {
      throw new DecisionError(`Question "${key}": ${why}`);
    };
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) fail("key must be 1-64 characters of A-Z, a-z, 0-9, _ or -.");
    if (!isPlainObject(question)) fail("must be an object.");
    if (!isText(question.instructions)) fail("`instructions` is required.");

    const { type, criteria } = question;
    if (type === "noul") {
      if (criteria !== undefined && !isPlainObject(criteria)) {
        fail("`criteria` for noul is {true_description, false_description}.");
      }
    } else if (type === "choice") {
      if (!isPlainObject(criteria)) fail("choice needs `criteria` as an object of option -> description.");
      const options = Object.keys(criteria);
      if (options.length < 2 || options.length > 255) fail("choice needs 2 to 255 options.");
      if (options.some((option) => !option || option.length > 128)) fail("option names must be 1-128 characters.");
      if (Object.values(criteria).some((text) => typeof text !== "string")) fail("option descriptions must be strings.");
    } else if (type === "score") {
      if (!Array.isArray(criteria) || criteria.length < 2 || criteria.length > 255) {
        fail("score needs `criteria` as a list of 2 to 255 level descriptions, lowest first.");
      }
      if (!criteria.every(isText)) fail("every score level needs a description.");
    } else {
      fail('`type` must be "noul", "choice" or "score".');
    }
  }
}

/** Turns text and local file paths into the API's `input`, plus an estimate of its token cost. */
export async function buildInput(text, files = []) {
  if (!Array.isArray(files)) throw new DecisionError("`files` must be a list of paths.");
  if (text !== undefined && typeof text !== "string") {
    throw new DecisionError("`input` must be a string. Send structured data as a JSON string.");
  }
  if (!isText(text) && files.length === 0) throw new DecisionError("Give `input` text, `files`, or both.");

  const textTokens = isText(text) ? Math.ceil(text.length / 4) : 0;
  if (files.length === 0) return { input: text, tokens: textTokens };

  const blocks = isText(text) ? [{ type: "text", text }] : [];
  let tokens = textTokens;
  let bytes = 0;
  for (const path of files) {
    if (typeof path !== "string" || !isAbsolute(path)) throw new DecisionError(`File path must be absolute: ${path}`);
    const known = FILE_TYPES[extname(path).toLowerCase()];
    if (!known) {
      throw new DecisionError(`Unsupported file type: ${path}. Allowed: ${Object.keys(FILE_TYPES).join(" ")}`);
    }
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new DecisionError(`File not found: ${path}`);
    bytes += info.size;
    if (bytes > MAX_FILE_BYTES) throw new DecisionError("Files are larger than 20 MB together.");
    const [type, mimeType, cost] = known;
    blocks.push({ type, mime_type: mimeType, data: (await readFile(path)).toString("base64") });
    tokens += cost;
  }
  return { input: blocks, tokens };
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const pacificDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" });

/**
 * Keeps this process inside requests/minute, tokens/minute and requests/day.
 * It cannot see other processes using the same Google project; their 429s are retried instead.
 */
export class RateLimiter {
  constructor({ rpm, tpm, rpd, now = Date.now, wait = sleep }) {
    Object.assign(this, { rpm, tpm, rpd, now, wait });
    this.window = [];
    this.day = "";
    this.dayCount = 0;
  }

  /** Resolves when a request may be sent. Set `.tokens` on the result once the real count is known. */
  async acquire(tokens, signal) {
    for (;;) {
      signal?.throwIfAborted();
      const time = this.now();
      this.window = this.window.filter((entry) => time - entry.at < 60_000);

      const day = pacificDate.format(time);
      if (day !== this.day) {
        this.day = day;
        this.dayCount = 0;
      }
      if (this.dayCount >= this.rpd) {
        throw new DecisionError(`Daily limit of ${this.rpd} requests reached. It resets at midnight Pacific time.`, {
          fatal: true,
        });
      }

      const used = this.window.reduce((sum, entry) => sum + entry.tokens, 0);
      // A single request bigger than the whole budget is still sent, on an empty window.
      const fits = this.window.length === 0 || (this.window.length < this.rpm && used + tokens <= this.tpm);
      if (fits) {
        const entry = { at: time, tokens };
        this.window.push(entry);
        this.dayCount += 1;
        return entry;
      }
      await this.wait(this.window[0].at + 60_000 - time, signal);
    }
  }
}

function retryDelay(response, attempt) {
  const header = Number(response?.headers.get("retry-after"));
  return header > 0 ? Math.min(header, 60) * 1000 : 2000 * 2 ** attempt;
}

export function createClient({ config = readConfig(), fetch = globalThis.fetch, limiter, wait = sleep } = {}) {
  const limits = limiter ?? new RateLimiter(config);

  async function send(body, estimate, signal) {
    if (!config.apiKey) {
      throw new DecisionError(
        "No Gemini API key. Set the GEMINI_API_KEY environment variable (or the plugin's API key option) and restart.",
        { fatal: true },
      );
    }
    const payload = JSON.stringify(body);

    for (let attempt = 0; ; attempt += 1) {
      const slot = await limits.acquire(estimate, signal);
      const last = attempt === MAX_ATTEMPTS - 1;
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let response;
      let data;
      try {
        response = await fetch(ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": config.apiKey },
          body: payload,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        data = await response.json().catch(() => null);
      } catch (error) {
        signal?.throwIfAborted();
        if (last) throw new DecisionError(`Could not reach the Decisions API: ${error.message}`);
        await wait(retryDelay(null, attempt), signal);
        continue;
      }

      if (response.ok && data?.answers) {
        if (data.usage?.total_input_tokens) slot.tokens = data.usage.total_input_tokens;
        return data;
      }
      if ([429, 500, 502, 503, 504].includes(response.status) && !last) {
        await wait(retryDelay(response, attempt), signal);
        continue;
      }
      const message = data?.error?.message ?? "no answers in the response";
      throw new DecisionError(`Decisions API returned HTTP ${response.status}: ${message}`, {
        status: response.status,
        fatal: [401, 403, 404].includes(response.status) || /api key/i.test(message),
      });
    }
  }

  async function decide({ input, files, questions }, signal) {
    validateQuestions(questions);
    const built = await buildInput(input, files);
    const estimate = built.tokens + Math.ceil(JSON.stringify(questions).length / 4);
    return send({ model: config.model, input: built.input, questions }, estimate, signal);
  }

  async function decideBatch({ items, questions }, signal, onProgress) {
    validateQuestions(questions);
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_BATCH_ITEMS) {
      throw new DecisionError(`\`items\` must be a list of 1 to ${MAX_BATCH_ITEMS}. Split larger jobs.`);
    }

    const results = new Array(items.length);
    let next = 0;
    let done = 0;
    let tokens = 0;
    let stopped = null;

    async function worker() {
      while (next < items.length) {
        const index = next++;
        const item = items[index] ?? {};
        const id = item.id ?? index;
        if (stopped) {
          results[index] = { id, error: `Not sent: ${stopped}` };
          continue;
        }
        try {
          const data = await decide({ input: item.input, files: item.files, questions }, signal);
          tokens += data.usage?.total_input_tokens ?? 0;
          results[index] = { id, answers: compactAnswers(data.answers) };
        } catch (error) {
          signal?.throwIfAborted();
          if (error.fatal) stopped = error.message;
          results[index] = { id, error: error.message };
        }
        onProgress?.(++done, items.length);
      }
    }

    await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, items.length) }, worker));
    const failed = results.filter((result) => result.error).length;
    return { results, summary: { total: items.length, ok: items.length - failed, failed, input_tokens: tokens } };
  }

  return { decide, decideBatch };
}

/** One value and confidence per question, so large batches stay readable. */
export function compactAnswers(answers) {
  return Object.fromEntries(
    Object.entries(answers).map(([key, answer]) => [
      key,
      { value: answer[answer.type] ?? null, confidence: answer.confidence },
    ]),
  );
}
