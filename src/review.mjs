// Lets one AI review the pull request and posts the result.
import { pathToFileURL } from "node:url";
import { PROVIDERS } from "./config.mjs";
import { marker, renderFailure, renderReview } from "./comment.mjs";
import { GitHubError, append, createGitHub, notice, warning } from "./github.mjs";
import { buildPrompt, selectFiles, wantsFullText } from "./prompt.mjs";
import { ProviderError, ask } from "./providers.mjs";

const MAX_DIFF = 600_000;
const MAX_FULL_TEXT = 300_000;
const GUIDE = ".github/ai-review.md";

function explain(error, provider) {
  const { label, secret } = PROVIDERS[provider];
  switch (error.kind) {
    case "quota":
      return `the ${label} API quota or credit is used up. Top it up, then comment \`/review ${provider}\`.`;
    case "auth":
      return `the ${label} API did not accept the key. Check the organization secret \`${secret}\` and that this repository may use it.`;
    case "declined":
      return `the model declined to review this change.`;
    case "timeout":
      return `${label} did not finish in time.`;
    case "length":
      return `the model reached its output limit before it wrote a review. To try again, comment \`/review ${provider}\`.`;
    default:
      return `the ${label} API returned an error. The log of this job has the details.`;
  }
}

async function readTexts(github, files, sha) {
  const wanted = files.filter(wantsFullText);
  const texts = new Map();
  let size = 0;
  for (let i = 0; i < wanted.length && size < MAX_FULL_TEXT; i += 8) {
    const batch = wanted.slice(i, i + 8);
    // Only extra context: without it, the review still has the diff.
    const found = await Promise.all(
      batch.map((file) => github.file(file.filename, sha).catch(() => null)),
    );
    found.forEach((text, index) => {
      if (text === null || size + text.length > MAX_FULL_TEXT) return;
      size += text.length;
      texts.set(batch[index].filename, text);
    });
  }
  return texts;
}

export async function review({
  provider,
  model,
  number,
  key,
  github,
  askOptions,
  summary,
  others = [],
}) {
  const { label } = PROVIDERS[provider];
  const pr = await github.pull(number);
  if (pr.draft || pr.state !== "open") {
    notice("No review: the pull request is a draft or not open any more.");
    return;
  }
  const sha = pr.head.sha;
  const fork = pr.head.repo?.full_name !== pr.base.repo.full_name;

  async function publish(renderBody) {
    const existing = (await github.comments(number)).find(
      (c) => c.user?.login === "github-actions[bot]" && c.body.startsWith(marker(provider)),
    );
    const body = renderBody(existing?.body);
    if (existing) await github.updateComment(existing.id, body);
    else await github.createComment(number, body);
  }

  let result;
  try {
    const { included, omitted } = selectFiles(await github.files(number), MAX_DIFF);
    if (!included.length) {
      notice("No review: the pull request has no text changes to review.");
      return;
    }
    // From the base branch, so that a pull request can't change the rules it is reviewed by.
    const guide = await github.file(GUIDE, pr.base.sha).catch((error) => {
      if (error.status === 404) return "";
      throw error;
    });
    const texts = await readTexts(github, included, sha);
    const prompt = buildPrompt({ pr, included, omitted, texts, guide });
    const answer = await ask(provider, { model, ...prompt }, { key, ...askOptions });
    const body = renderReview({ provider, label, answer, sha, omitted, others, fork });
    append(summary, body);
    result = () => body;
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    console.log(error.message);
    const reason = explain(error, provider);
    warning(`${label}: ${reason}`);
    result = (previous) =>
      renderFailure({ provider, label, reason, sha, previous, others, fork });
  }
  await publish(result);
}

async function main(env) {
  try {
    await review({
      provider: env.PROVIDER,
      model: env.MODEL,
      number: Number(env.PR_NUMBER),
      key: env.API_KEY,
      others: (env.OTHERS ?? "").split(",").filter(Boolean),
      github: createGitHub({
        token: env.GITHUB_TOKEN,
        repo: env.GITHUB_REPOSITORY,
        baseUrl: env.GITHUB_API_URL,
      }),
      summary: env.GITHUB_STEP_SUMMARY,
    });
  } catch (error) {
    // The review is advice: an outage must not turn the check red. A bug in this code does.
    if (!(error instanceof GitHubError)) throw error;
    warning(`The review could not be posted. ${error.message}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
