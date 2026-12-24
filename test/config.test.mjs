import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { parseCommand, parseReviewers, PROVIDERS } from "../src/config.mjs";

test("reads the reviewers and ignores comments and empty lines", () => {
  const { reviewers, problems } = parseReviewers(
    "# who reviews\r\ndeepseek auto model-a\r\n\r\nclaude comment model-b private # note\nopenai off\n",
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(
    reviewers.map((r) => [r.provider, r.mode, r.model, r.allowPrivate, r.secret]),
    [
      ["deepseek", "auto", "model-a", false, "DEEPSEEK_API_KEY"],
      ["claude", "comment", "model-b", true, "ANTHROPIC_API_KEY"],
      ["openai", "off", "", false, "OPENAI_API_KEY"],
    ],
  );
});

test("a wrong line is reported and doesn't stop the others", () => {
  const { reviewers, problems } = parseReviewers(
    "gemini auto x\nclaude always x\nclaude auto\nconstructor auto x\nopenai auto x secret\ndeepseek auto x\ndeepseek comment y",
  );
  assert.deepEqual(reviewers.map((r) => [r.provider, r.mode]), [["deepseek", "auto"]]);
  assert.equal(problems.length, 6);
});

test("an unset variable means no reviewers", () => {
  assert.deepEqual(parseReviewers(undefined), { reviewers: [], problems: [] });
});

test("reads /review comments", () => {
  assert.deepEqual(parseCommand("/review"), []);
  assert.deepEqual(parseCommand("/review Claude, openai\r\nplease"), ["claude", "openai"]);
  assert.equal(parseCommand("/reviewer"), null);
  assert.equal(parseCommand("please /review"), null);
  assert.equal(parseCommand(null), null);
});

test("every AI has an icon for its comment", () => {
  for (const name of Object.keys(PROVIDERS)) {
    assert.ok(existsSync(new URL(`../icons/${name}.png`, import.meta.url)), name);
  }
});
