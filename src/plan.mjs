// Decides which AIs review this event. Runs before any job that sees an API key.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { LABEL, parseCommand, parseReviewers } from "./config.mjs";
import { GitHubError, append, createGitHub, notice, warning } from "./github.mjs";

const NOTHING = (reason) => ({ reviewers: [], reason });

export async function plan({ eventName, event, config, github }) {
  const { reviewers, problems } = parseReviewers(config);
  const allowed = reviewers.filter(
    (r) => r.mode !== "off" && (r.allowPrivate || !event.repository.private),
  );
  // The review of an AI that runs by itself tells people which others they can ask.
  const others = allowed.filter((r) => r.mode === "comment").map((r) => r.provider);
  const done = (result) => ({
    problems,
    ...result,
    reviewers: result.reviewers.map((r) => (r.mode === "auto" ? { ...r, others } : r)),
  });

  // Names after "review:" or /review that match no AI are reported, not ignored.
  const checkNames = (names, prefix) => {
    for (const name of names) {
      if (!allowed.some((r) => r.provider === name)) {
        problems.push(`${prefix}${name}: no such reviewer is switched on for this repository`);
      }
    }
  };

  if (eventName === "pull_request") {
    const pr = event.pull_request;
    if (pr.draft) return done(NOTHING("the pull request is a draft"));
    // Not `head.repo.fork`: that is also true for a branch of a repository that is itself a fork.
    if (pr.head.repo?.full_name !== pr.base.repo.full_name) {
      return done(NOTHING("the pull request comes from a fork; a maintainer can comment /review"));
    }
    // A label asks for one review: when it is set, or, if that was on a draft, once the pull request
    // is ready. Not on `opened`: GitHub sends `labeled` as well for a label set at creation.
    // GitHub lets only people with triage access or more set labels.
    const labels = { labeled: [event.label], ready_for_review: pr.labels }[event.action] ?? [];
    const names = labels
      .filter((label) => label.name.startsWith(LABEL))
      .map((label) => label.name.slice(LABEL.length));
    checkNames(names, LABEL);
    const auto = event.action !== "labeled" && pr.user.type !== "Bot";
    const selected = allowed.filter(
      (r) => names.includes(r.provider) || (auto && r.mode === "auto"),
    );
    return done(
      selected.length
        ? { number: pr.number, reviewers: selected }
        : NOTHING("no reviewer is set to auto or asked for with a label"),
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
    checkNames(names, "/review ");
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
