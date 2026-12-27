import assert from "node:assert/strict";
import { test } from "node:test";
import { ask } from "../src/providers.mjs";
import { ANSWERS, QUOTA, serve, sse } from "./helpers.mjs";

const request = { model: "m-1", system: "rules", user: "diff" };
const call = (provider, url, more = {}) =>
  ask(provider, request, { key: "k", url, delaysMs: [1, 1], ...more });

for (const provider of Object.keys(ANSWERS)) {
  test(`${provider}: puts the answer together, without the reasoning`, async (t) => {
    const { url, requests } = await serve(t, () => ({ body: ANSWERS[provider] }));
    assert.deepEqual(await call(provider, url), {
      text: "No problems found.",
      truncated: false,
      model: "m-1",
      input: 15,
      output: 7,
    });
    assert.equal(requests[0].body.model, "m-1");
    assert.equal(requests[0].body.stream, true);
    assert.match(requests[0].headers["x-api-key"] ?? requests[0].headers.authorization, /k$/);
  });

  test(`${provider}: a used-up quota is recognized and not tried again`, async (t) => {
    for (const response of QUOTA[provider]) {
      const { url, requests } = await serve(t, () => response);
      await assert.rejects(call(provider, url), { kind: "quota" });
      assert.equal(requests.length, 1);
    }
  });

  test(`${provider}: tries again after a rate limit, an outage and a broken answer`, async (t) => {
    const cut = ANSWERS[provider].slice(0, ANSWERS[provider].indexOf("found."));
    const { url, requests } = await serve(
      t,
      (_, n) =>
        [
          { status: 429, body: { error: { type: "rate_limit_error", message: "slow down" } } },
          { status: 503, body: "<html>" },
          { body: ANSWERS[provider] },
        ][n - 1],
    );
    assert.equal((await call(provider, url)).text, "No problems found.");
    assert.equal(requests.length, 3);
    const broken = await serve(t, (_, n) => ({
      body: n === 1 ? `${cut.slice(0, cut.lastIndexOf("data:"))}` : ANSWERS[provider],
    }));
    assert.equal((await call(provider, broken.url)).text, "No problems found.");
  });

  test(`${provider}: a refused key is not tried again and stays out of the message`, async (t) => {
    const { url, requests } = await serve(t, () => ({
      status: 401,
      body: { error: { message: "Incorrect API key: sk-abc***xyz." } },
    }));
    await assert.rejects(call(provider, url), (error) => {
      assert.equal(error.kind, "auth");
      assert.doesNotMatch(error.message, /abc|xyz/);
      return true;
    });
    assert.equal(requests.length, 1);
    await assert.rejects(call(provider, url, { key: "" }), { kind: "auth" });
  });
}

test("a refusal is an error, a full output is marked", async (t) => {
  const claude = (reason) =>
    sse(
      { type: "content_block_delta", delta: { type: "text_delta", text: "Part" } },
      { type: "message_delta", delta: { stop_reason: reason } },
      { type: "message_stop" },
    );
  const refusal = await serve(t, () => ({ body: claude("refusal") }));
  await assert.rejects(call("claude", refusal.url), { kind: "declined" });
  const full = await serve(t, () => ({ body: claude("max_tokens") }));
  assert.equal((await call("claude", full.url)).truncated, true);
  const openai = await serve(t, () => ({
    body: sse(
      { type: "response.output_text.delta", delta: "Part" },
      { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } },
    ),
  }));
  assert.equal((await call("openai", openai.url)).truncated, true);
});

for (const [provider, limit, body] of [
  [
    "claude",
    { max_tokens: 128_000 },
    sse({ type: "message_delta", delta: { stop_reason: "max_tokens" } }, { type: "message_stop" }),
  ],
  [
    "openai",
    { max_output_tokens: 128_000 },
    sse({
      type: "response.incomplete",
      response: { incomplete_details: { reason: "max_output_tokens" } },
    }),
  ],
  [
    "deepseek",
    { max_tokens: 150_000 },
    sse(
      { choices: [{ delta: { reasoning_content: "secret thoughts" } }] },
      { choices: [{ delta: {}, finish_reason: "length" }] },
    ),
  ],
]) {
  test(`${provider}: an output used up by thinking is recognized and not tried again`, async (t) => {
    const { url, requests } = await serve(t, () => ({ body }));
    await assert.rejects(call(provider, url), { kind: "length" });
    assert.equal(requests.length, 1);
    assert.partialDeepStrictEqual(requests[0].body, limit);
  });
}

test("gives up when the time is over", async (t) => {
  const { url } = await serve(t, () => ({ status: 503 }));
  await assert.rejects(call("claude", url, { budgetMs: 100, delaysMs: [5000] }), { kind: "timeout" });
});
