import assert from "node:assert/strict";
import { test } from "node:test";
import { plan } from "../src/plan.mjs";

const config = "deepseek auto a\nclaude comment b private\nopenai comment c";
const repo = "taikoxyz/some-fork";
const pull = (over = {}) => ({
  number: 5,
  state: "open",
  draft: false,
  user: { login: "ann", type: "User" },
  // The repository itself is a fork of another one, as dao-contracts is
  head: { repo: { full_name: repo, fork: true } },
  base: { repo: { full_name: repo } },
  ...over,
});
const run = (eventName, event, { permission = "write", pr = pull(), text = config } = {}) =>
  plan({
    eventName,
    event: { repository: { private: false }, ...event },
    config: text,
    github: { permission: async () => permission, pull: async () => pr },
  });
const onPull = (over, extra = {}) => run("pull_request", { pull_request: pull(over), ...extra });
const comment = (body, options, extra = {}) =>
  run(
    "issue_comment",
    {
      issue: { number: 5, pull_request: {} },
      comment: { body, user: { login: "ann", type: "User" } },
      ...extra,
    },
    options,
  );
const names = (result) => result.reviewers.map((r) => r.provider);

test("a push starts the reviewers that are set to auto, also in a repository that is a fork", async () => {
  const result = await onPull();
  assert.deepEqual(names(result), ["deepseek"]);
  assert.equal(result.number, 5);
});

test("a draft is not reviewed, not even with /review", async () => {
  assert.deepEqual(names(await onPull({ draft: true })), []);
  assert.deepEqual(names(await comment("/review", { pr: pull({ draft: true }) })), []);
  assert.deepEqual(names(await comment("/review claude", { pr: pull({ draft: true }) })), []);
});

test("a pull request from a fork, a deleted fork or a bot is not reviewed by itself", async () => {
  assert.deepEqual(names(await onPull({ head: { repo: { full_name: "eve/some-fork" } } })), []);
  assert.deepEqual(names(await onPull({ head: { repo: null } })), []);
  assert.deepEqual(names(await onPull({ user: { login: "x[bot]", type: "Bot" } })), []);
});

test("/review starts everyone, or only those it names", async () => {
  assert.deepEqual(names(await comment("/review")), ["deepseek", "claude", "openai"]);
  assert.deepEqual(names(await comment("/review openai")), ["openai"]);
  const typo = await comment("/review cloude");
  assert.deepEqual(names(typo), []);
  assert.equal(typo.problems.length, 1);
});

test("/review needs write access and an open pull request", async () => {
  assert.deepEqual(names(await comment("/review", { permission: "read" })), []);
  assert.deepEqual(names(await comment("/review", { permission: "none" })), []);
  assert.deepEqual(names(await comment("/review", { pr: pull({ state: "closed" }) })), []);
  assert.deepEqual(names(await comment("looks good")), []);
  assert.deepEqual(names(await comment("/review", {}, { issue: { number: 5 } })), []);
});

test("private code only goes to the AIs marked with private", async () => {
  const repository = { private: true };
  assert.deepEqual(names(await onPull({}, { repository })), []);
  assert.deepEqual(names(await comment("/review", {}, { repository })), ["claude"]);
});

test("without the variable, nothing runs", async () => {
  assert.deepEqual(names(await comment("/review", { text: "" })), []);
});
