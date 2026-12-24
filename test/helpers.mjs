import http from "node:http";

/** Starts a server; `handler(request, body)` returns {status, headers, body}. */
export async function serve(t, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const request = { method: req.method, url: req.url, headers: req.headers };
    request.body = text ? JSON.parse(text) : undefined;
    requests.push(request);
    const { status = 200, headers = {}, body = "" } = handler(request, requests.length);
    res.writeHead(status, headers);
    // In small pieces, so that events are split across chunks
    const data = typeof body === "string" ? body : JSON.stringify(body);
    for (let i = 0; i < data.length; i += 50) res.write(data.slice(i, i + 50));
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

export const sse = (...events) =>
  events.map((e) => `event: ${e.type ?? "x"}\ndata: ${JSON.stringify(e)}\n\n`).join(": ping\n\n");

export const ANSWERS = {
  claude: sse(
    { type: "message_start", message: { model: "m-1", usage: { input_tokens: 10, cache_read_input_tokens: 5 } } },
    { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "secret thoughts" } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "No problems " } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "found." } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } },
    { type: "message_stop" },
  ),
  openai: sse(
    { type: "response.created", response: {} },
    { type: "response.output_text.delta", delta: "No problems " },
    { type: "response.output_text.delta", delta: "found." },
    { type: "response.completed", response: { model: "m-1", usage: { input_tokens: 15, output_tokens: 7 } } },
  ),
  deepseek:
    ": keep-alive\n\n" +
    sse(
      { model: "m-1", choices: [{ delta: { reasoning_content: "secret thoughts" } }] },
      { model: "m-1", choices: [{ delta: { content: "No problems " } }] },
      { model: "m-1", choices: [{ delta: { content: "found." }, finish_reason: "stop" }] },
      { model: "m-1", choices: [], usage: { prompt_tokens: 15, completion_tokens: 7 } },
    ) +
    "data: [DONE]\n\n",
};

export const QUOTA = {
  claude: [
    { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } } },
    { status: 402, body: { type: "error", error: { type: "billing_error", message: "Billing problem" } } },
    { status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "x", details: { error_code: "enforced_spend_limit_reached" } } } },
  ],
  openai: [
    { status: 429, body: { error: { type: "insufficient_quota", code: "credit_balance_exhausted", message: "x" } } },
    { status: 429, body: { error: { type: "insufficient_quota", code: "insufficient_quota", message: "x" } } },
    { status: 429, body: { error: { type: "other", code: "project_spend_limit_exceeded", message: "x" } } },
    { status: 200, body: sse({ type: "response.failed", response: { error: { code: "insufficient_quota", message: "x" } } }) },
  ],
  deepseek: [{ status: 402, body: { error: { message: "Insufficient Balance", type: "unknown_error" } } }],
};
