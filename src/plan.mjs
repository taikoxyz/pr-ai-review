// Decides which AIs review this event. Runs before any job that sees an API key.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseCommand, parseReviewers } from "./config.mjs";
import { GitHubError, append, createGitHub, notice, warning } from "./github.mjs";

const NOTHING = (reason) => ({ reviewers: [], reason });

export async function plan({ eventName, event, config, github }) {
  const { reviewers, problems } = parseReviewers(config);
  const allowed = reviewers.filter(
    (r) => r.mode !== "off" && (r.allowPrivate || !event.repository.private),
  );
  const done = (result) => ({ problems, ...result });

  if (eventName === "pull_request") {
    const pr = event.pull_request;
    if (pr.draft) return done(NOTHING("the pull request is a draft"));
    // Not `head.repo.fork`: that is also true for a branch of a repository that is itself a fork.
    if (pr.head.repo?.full_name !== pr.base.repo.full_name) {
      return done(NOTHING("the pull request comes from a fork; a maintainer can comment /review"));
    }
    if (pr.user.type === "Bot") return done(NOTHING("the pull request was opened by a bot"));
    const selected = allowed.filter((r) => r.mode === "auto");
    return done(
      selected.length
        ? { number: pr.number, reviewers: selected }
        : NOTHING("no reviewer is set to auto for this repository"),
    );
  }

  if (eventName === "issue_comment") {
    const names = parseCommand(event.comment.body);
    if (!event.issue.pull_request || !names) return done(NOTHING("not a /review comment"));
    const user = event.comment.user;
    // The permission itself, not `author_association`: that hides private organization members.
    if (user.type === "Bot" || !["admin", "write"].includes(await github.permission(user.login))) {
      return done(NOTHING("only people with write access can ask for a review"));
    }
    const pr = await github.pull(event.issue.number);
    if (pr.state !== "open") return done(NOTHING("the pull request is not open"));
    if (pr.draft) return done(NOTHING("the pull request is a draft; mark it as ready first"));
    for (const name of names) {
      if (!allowed.some((r) => r.provider === name)) {
        problems.push(`/review ${name}: no such reviewer is switched on for this repository`);
      }
    }
    const selected = allowed.filter((r) => !names.length || names.includes(r.provider));
    return done(
      selected.length
        ? { number: pr.number, reviewers: selected }
        : NOTHING("no matching reviewer is switched on for this repository"),
    );
  }

  return done(NOTHING(`nothing to do for the event ${eventName}`));
}

async function main(env) {
  const github = createGitHub({
    token: env.GITHUB_TOKEN,
    repo: env.GITHUB_REPOSITORY,
    baseUrl: env.GITHUB_API_URL,
  });
  let result;
  try {
    result = await plan({
      eventName: env.GITHUB_EVENT_NAME,
      event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")),
      config: env.AI_REVIEWERS,
      github,
    });
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    result = { problems: [error.message], ...NOTHING("GitHub could not be asked") };
  }
  result.problems.forEach(warning);
  if (result.reason) notice(`No review: ${result.reason}.`);
  append(env.GITHUB_OUTPUT, `number=${result.number ?? ""}`);
  append(env.GITHUB_OUTPUT, `reviewers=${JSON.stringify(result.reviewers)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
