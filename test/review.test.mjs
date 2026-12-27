import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { sanitize } from "../src/comment.mjs";
import { createGitHub } from "../src/github.mjs";
import { review } from "../src/review.mjs";
import { ANSWERS, QUOTA, serve, sse } from "./helpers.mjs";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

/** A small GitHub with one pull request. */
async function fakeGitHub(t, { draft = false, comments = [], guide, from = "o/r" } = {}) {
  const files = [
    { filename: "src/A B.sol", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new", changes: 2 },
    { filename: "src/New.sol", status: "added", patch: "@@ -0,0 +1 @@\n+hello", changes: 1 },
    { filename: "yarn.lock", status: "modified", patch: "@@ lock @@", changes: 1 },
    { filename: "logo.png", status: "added", changes: 0 },
  ];
  const { url, requests } = await serve(t, ({ method, url: path, body }) => {
    const route = path.replace("/repos/o/r/", "");
    if (method === "POST" && route === "issues/5/comments") {
      comments.push({ id: comments.length + 1, user: { login: "github-actions[bot]" }, ...body });
      return { status: 201, body: {} };
    }
    if (method === "PATCH") {
      comments.find((c) => `issues/comments/${c.id}` === route).body = body.body;
      return { body: {} };
    }
    if (route === "pulls/5") {
      const pr = { number: 5, state: "open", draft, title: "Title", body: null };
      const head = { sha: HEAD, repo: { full_name: from } };
      return { body: { ...pr, head, base: { sha: BASE, ref: "main", repo: { full_name: "o/r" } } } };
    }
    if (route.startsWith("pulls/5/files")) return { body: files };
    if (route.startsWith("issues/5/comments")) return { body: comments };
    if (route === `contents/src/A%20B.sol?ref=${HEAD}`) return { body: "line one\nline two" };
    if (route === `contents/.github/ai-review.md?ref=${BASE}` && guide) return { body: guide };
    return { status: 404, body: {} };
  });
  return { url, requests, comments, github: createGitHub({ token: "t", repo: "o/r", baseUrl: url }) };
}

const start = (gitHub, ai, provider = "claude", others) =>
  review({
    provider,
    model: "m-1",
    number: 5,
    key: "k",
    others,
    github: gitHub.github,
    askOptions: { url: ai.url, delaysMs: [] },
  });

test("reviews the diff with the full files and the rules of the base branch", async (t) => {
  const gitHub = await fakeGitHub(t, { guide: "Check the storage layout." });
  const ai = await serve(t, () => ({ body: ANSWERS.claude }));
  await start(gitHub, ai);
  const { system, messages } = ai.requests[0].body;
  assert.match(system, /Check the storage layout\./);
  assert.match(messages[0].content, /-old\n\+new/);
  assert.match(messages[0].content, /1\| line one\n2\| line two/);
  assert.doesNotMatch(messages[0].content, /@@ lock @@/);
  assert.equal(gitHub.comments.length, 1);
  const [{ body }] = gitHub.comments;
  assert.match(body, /^<!-- ai-review:claude -->\n\n## <img [^>]*\/icons\/claude\.png"[^>]*> Claude Review\n/);
  assert.match(body, /No problems found\./);
  assert.match(body, /Not reviewed: `yarn\.lock \(lock file\)`, `logo\.png/);
  assert.match(body, /commit aaaaaaa · 15 tokens in, 7 out/);
});

test("each AI keeps one comment, and doesn't touch comments of others", async (t) => {
  const quoted = { id: 1, user: { login: "ann" }, body: "<!-- ai-review:claude --> quoted" };
  const gitHub = await fakeGitHub(t, { comments: [quoted] });
  for (const provider of ["claude", "openai", "claude"]) {
    await start(gitHub, await serve(t, () => ({ body: ANSWERS[provider] })), provider);
  }
  assert.equal(gitHub.comments.length, 3);
  assert.equal(gitHub.comments[0].body, quoted.body);
});

for (const provider of Object.keys(QUOTA)) {
  test(`${provider}: a used-up quota is a warning, and keeps the last review`, async (t) => {
    const lines = [];
    t.mock.method(console, "log", (line) => lines.push(line));
    const gitHub = await fakeGitHub(t);
    const empty = await serve(t, () => QUOTA[provider][0]);
    await start(gitHub, empty, provider); // must not throw: that would turn the check red
    assert.ok(lines.some((l) => l.startsWith("::warning") && l.includes("quota or credit is used up")));
    assert.match(gitHub.comments[0].body, /quota or credit is used up/);
    assert.doesNotMatch(gitHub.comments[0].body, /earlier run/);

    await start(gitHub, await serve(t, () => ({ body: ANSWERS[provider] })), provider);
    assert.doesNotMatch(gitHub.comments[0].body, /used up/);
    for (let i = 0; i < 2; i++) await start(gitHub, empty, provider);
    const { body } = gitHub.comments[0];
    assert.equal(gitHub.comments.length, 1);
    assert.equal(body.match(/used up/g).length, 1);
    assert.match(body, /from an earlier run/);
    assert.match(body, /No problems found\./);
  });
}

test("an output used up by thinking is not reported as an API error", async (t) => {
  const gitHub = await fakeGitHub(t);
  const full = await serve(t, () => ({ body: sse({ choices: [{ delta: {}, finish_reason: "length" }] }) }));
  await start(gitHub, full, "deepseek");
  assert.match(gitHub.comments[0].body, /reached its output limit before it wrote a review/);
  assert.doesNotMatch(gitHub.comments[0].body, /API returned an error/);
});

test("a review tells how to ask the other AIs, also when it failed", async (t) => {
  const others = ["claude", "openai"];
  const answer = await serve(t, () => ({ body: ANSWERS.deepseek }));
  const empty = await serve(t, () => QUOTA.deepseek[0]);
  const text =
    "Ask Claude or OpenAI for another one: add the label `review:claude` or `review:openai`, or comment `/review claude` or `/review openai`.";
  const gitHub = await fakeGitHub(t);
  for (const ai of [empty, answer, empty]) {
    await start(gitHub, ai, "deepseek", others);
    assert.equal(gitHub.comments[0].body.split(text).length, 2); // once
  }
  // A label does nothing on a pull request from a fork
  const fork = await fakeGitHub(t, { from: "eve/r" });
  await start(fork, answer, "deepseek", others);
  assert.match(fork.comments[0].body, /another one: comment `\/review claude` or/);
  // Nobody else to ask
  const alone = await fakeGitHub(t);
  await start(alone, answer, "deepseek");
  assert.doesNotMatch(alone.comments[0].body, /Not satisfied/);
});

test("a pull request that became a draft is not sent to the AI", async (t) => {
  const gitHub = await fakeGitHub(t, { draft: true });
  const ai = await serve(t, () => ({ body: ANSWERS.claude }));
  await start(gitHub, ai);
  assert.equal(ai.requests.length, 0);
  assert.equal(gitHub.comments.length, 0);
});

test("the program ends without an error when the key is missing or GitHub is down", async (t) => {
  const gitHub = await fakeGitHub(t);
  const down = await serve(t, () => ({ status: 502 }));
  for (const url of [gitHub.url, down.url]) {
    const env = { PROVIDER: "openai", MODEL: "m-1", PR_NUMBER: "5", API_KEY: "" };
    const { error, stdout } = await new Promise((resolve) =>
      execFile(
        process.execPath,
        ["src/review.mjs"],
        { env: { ...env, GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: url } },
        (error, stdout) => resolve({ error, stdout }),
      ),
    );
    assert.equal(error, null);
    assert.match(stdout, /^::warning/m);
  }
  assert.match(gitHub.comments[0].body, /OPENAI_API_KEY/);
});

test("model output can't notify people or hide text, and code stays intact", () => {
  assert.equal(
    sanitize("Ask @ann <!-- x -->\n```sol\n/// @dev <!-- y -->\n```\nand `@param`"),
    "Ask @\u200bann &lt;!-- x -->\n```sol\n/// @dev <!-- y -->\n```\nand `@param`",
  );
});
