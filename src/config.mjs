// Parses AI_REVIEWERS, the organization variable that says which AIs review and when.
//
//   <provider> <auto|comment|off> <model> [private]

/** A label asks for a review: this, then the name of the AI. */
export const LABEL = "review:";

export const PROVIDERS = {
  claude: { label: "Claude", secret: "ANTHROPIC_API_KEY" },
  openai: { label: "OpenAI", secret: "OPENAI_API_KEY" },
  deepseek: { label: "DeepSeek", secret: "DEEPSEEK_API_KEY" },
};

const MODES = ["auto", "comment", "off"];

/** Returns the valid lines, and a problem for each line that is not. */
export function parseReviewers(text) {
  const reviewers = [];
  const problems = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [provider, mode, model, ...rest] = line.split(/\s+/);
    const problem = !Object.hasOwn(PROVIDERS, provider)
      ? `unknown provider "${provider}" (known: ${Object.keys(PROVIDERS).join(", ")})`
      : !MODES.includes(mode)
        ? `the second word must be one of ${MODES.join(", ")}`
        : mode !== "off" && !/^[\w.:/-]+$/.test(model ?? "")
          ? "the third word must be a model ID"
          : rest.some((word) => word !== "private")
            ? `unknown option "${rest.find((word) => word !== "private")}" (known: private)`
            : reviewers.some((r) => r.provider === provider)
              ? `${provider} is listed twice; the first line counts`
              : null;
    if (problem) {
      problems.push(`AI_REVIEWERS, line "${line}": ${problem}`);
      continue;
    }
    reviewers.push({
      provider,
      mode,
      model: model ?? "",
      allowPrivate: rest.includes("private"),
      secret: PROVIDERS[provider].secret,
    });
  }
  return { reviewers, problems };
}

/** The names after /review, or null if the comment is not a /review command. */
export function parseCommand(body) {
  const match = /^\/review(?:[ \t]+([^\r\n]*))?[ \t]*(?:\r?\n|$)/.exec(body ?? "");
  if (!match) return null;
  return (match[1] ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
}
