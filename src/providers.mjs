// One streaming request per provider, over plain HTTPS. No packages are installed, so nothing else
// runs next to the API key. node:https rather than fetch, because fetch gives up when a model thinks
// for more than five minutes without sending anything.
import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { PROVIDERS } from "./config.mjs";

const MAX_OUTPUT_TOKENS = 64_000;
// Thinking counts too. With 64,000, DeepSeek at times used all of it to think and wrote no review.
const DEEPSEEK_MAX_OUTPUT_TOKENS = 150_000;

// DeepSeek writes about 70 tokens a second, so its whole output takes up to 36 minutes.
const BUDGET_MS = { deepseek: 45 * 60_000 };
const DEFAULT_BUDGET_MS = 25 * 60_000;

/** kind: quota, auth, declined, timeout, length or other */
export class ProviderError extends Error {
  constructor(kind, message, { retryable = false, retryAfter } = {}) {
    // The message ends up in a log that may be public.
    super(message.replace(/\b(sk|org|proj)-[\w*.-]+/g, "[$1]").replace(/\s+/g, " "));
    Object.assign(this, { kind, retryable, retryAfter });
  }
}

const QUOTA_CODES = new Set([
  "billing_error",
  "billing_hard_limit_reached",
  "enforced_spend_limit_reached",
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

export function toProviderError(status, error = {}, retryAfter) {
  const codes = [error.type, error.code, error.details?.error_code].filter(Boolean);
  const text = `${status ? `HTTP ${status}` : "stream error"} ${codes.join("/")}: ${error.message ?? ""}`;
  if (
    status === 402 ||
    codes.some((code) => QUOTA_CODES.has(code)) ||
    /credit balance is too low|insufficient balance/i.test(error.message ?? "")
  ) {
    return new ProviderError("quota", text);
  }
  if (status === 401 || status === 403) return new ProviderError("auth", text);
  // An error inside the stream has no status; the request itself was accepted, so try again.
  const retryable = !status || [408, 409, 429].includes(status) || status >= 500;
  return new ProviderError("other", text, { retryable, retryAfter });
}

const API = {
  claude: {
    url: "https://api.anthropic.com/v1/messages",
    headers: (key) => ({
      "x-api-key": key,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "server-side-fallback-2026-07-01",
    }),
    body: ({ model, system, user }) => ({
      model,
      system,
      messages: [{ role: "user", content: user }],
      max_tokens: MAX_OUTPUT_TOKENS,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      // If a safety classifier declines the request, the API runs it on another Claude model.
      fallbacks: "default",
      stream: true,
    }),
    read(state, data) {
      if (data.type === "message_start") {
        const { model, usage = {} } = data.message;
        state.model = model;
        state.input =
          (usage.input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0);
      } else if (data.type === "content_block_start" && data.content_block?.type === "fallback") {
        state.model = data.content_block.to?.model ?? state.model;
      } else if (data.type === "content_block_delta" && data.delta.type === "text_delta") {
        state.text += data.delta.text;
      } else if (data.type === "message_delta") {
        state.stop = { max_tokens: "length", refusal: "declined" }[data.delta.stop_reason] ?? "end";
        state.output = data.usage?.output_tokens ?? state.output;
      } else if (data.type === "message_stop") {
        state.done = true;
      } else if (data.type === "error") {
        throw toProviderError(0, data.error);
      }
    },
  },

  openai: {
    url: "https://api.openai.com/v1/responses",
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    body: ({ model, system, user }) => ({
      model,
      instructions: system,
      input: user,
      max_output_tokens: MAX_OUTPUT_TOKENS,
      reasoning: { effort: "high" },
      store: false,
      stream: true,
    }),
    read(state, data) {
      const response = data.response ?? {};
      if (data.type === "response.output_text.delta") {
        state.text += data.delta;
      } else if (data.type === "response.refusal.delta") {
        state.stop = "declined";
      } else if (data.type === "response.completed" || data.type === "response.incomplete") {
        state.model = response.model ?? state.model;
        state.input = response.usage?.input_tokens;
        state.output = response.usage?.output_tokens;
        const reason = response.incomplete_details?.reason;
        if (reason === "content_filter") state.stop = "declined";
        else if (data.type === "response.incomplete") state.stop = "length";
        else state.stop ??= "end";
        state.done = true;
      } else if (data.type === "response.failed") {
        throw toProviderError(0, response.error ?? {});
      } else if (data.type === "error") {
        throw toProviderError(0, data.error ?? { code: data.code, message: data.message });
      }
    },
  },

  deepseek: {
    url: "https://api.deepseek.com/chat/completions",
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    body: ({ model, system, user }) => ({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: DEEPSEEK_MAX_OUTPUT_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
    }),
    read(state, data) {
      if (data.error) throw toProviderError(0, data.error);
      const choice = data.choices?.[0];
      state.model = data.model ?? state.model;
      state.text += choice?.delta?.content ?? "";
      if (data.usage) {
        state.input = data.usage.prompt_tokens;
        state.output = data.usage.completion_tokens;
      }
      const reason = choice?.finish_reason;
      if (!reason) return;
      if (reason === "insufficient_system_resource" || reason === "aborted") {
        throw new ProviderError("other", `the provider stopped early (${reason})`, {
          retryable: true,
        });
      }
      state.stop = { length: "length", content_filter: "declined" }[reason] ?? "end";
      state.done = true;
    },
  },
};

function post(url, headers, body, signal) {
  const payload = Buffer.from(JSON.stringify(body));
  const client = url.startsWith("http:") ? http : https;
  return new Promise((resolve, reject) => {
    client
      .request(
        url,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": payload.length,
            accept: "text/event-stream",
            "user-agent": "ai-review",
            ...headers,
          },
          signal,
        },
        resolve,
      )
      .on("error", reject)
      .end(payload);
  });
}

async function* events(response) {
  let buffer = "";
  response.setEncoding("utf8");
  for await (const chunk of response) {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    // Every provider sends each event as a single data line.
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
  }
}

async function attempt(provider, request, { key, url, signal }) {
  const api = API[provider];
  const response = await post(url, api.headers(key), api.body(request), signal);
  if (response.statusCode !== 200) {
    let text = "";
    response.setEncoding("utf8");
    for await (const chunk of response) text += chunk;
    let error;
    try {
      error = JSON.parse(text).error;
    } catch {
      // Not JSON, for example the error page of a proxy
    }
    if (typeof error !== "object" || !error) error = { message: String(error ?? text).slice(0, 300) };
    throw toProviderError(response.statusCode, error, Number(response.headers["retry-after"]));
  }
  const state = { text: "", model: request.model };
  for await (const data of events(response)) api.read(state, data);
  if (!state.done) {
    throw new ProviderError("other", "the answer broke off", { retryable: true });
  }
  if (state.stop === "declined") throw new ProviderError("declined", "the model declined");
  if (!state.text.trim()) {
    const kind = state.stop === "length" ? "length" : "other";
    throw new ProviderError(kind, `the model returned no text (stopped at: ${state.stop})`);
  }
  return {
    text: state.text.trim(),
    truncated: state.stop === "length",
    model: state.model,
    input: state.input,
    output: state.output,
  };
}

/** Asks the provider for a review. Throws only a ProviderError. */
export async function ask(provider, request, options) {
  const { key, delaysMs = [5_000, 30_000] } = options;
  const budgetMs = options.budgetMs ?? BUDGET_MS[provider] ?? DEFAULT_BUDGET_MS;
  const url = options.url ?? API[provider].url;
  if (!key) throw new ProviderError("auth", `${PROVIDERS[provider].secret} is not set`);
  const signal = AbortSignal.timeout(budgetMs);
  for (let tries = 0; ; tries++) {
    let failure;
    try {
      return await attempt(provider, request, { key, url, signal });
    } catch (error) {
      failure =
        error instanceof ProviderError
          ? error
          : new ProviderError("other", `connection: ${error.message}`, { retryable: true });
    }
    if (!signal.aborted && failure.retryable && tries < delaysMs.length) {
      const wait = Math.max(delaysMs[tries], Math.min(failure.retryAfter || 0, 120) * 1000);
      console.log(`Attempt ${tries + 1} failed (${failure.message}); trying again in ${wait} ms.`);
      await sleep(wait, undefined, { signal }).catch(() => {});
    }
    if (signal.aborted) {
      throw new ProviderError("timeout", `no complete answer within ${budgetMs / 60_000} minutes`);
    }
    if (!failure.retryable || tries >= delaysMs.length) throw failure;
  }
}
