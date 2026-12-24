// One comment per AI on each pull request, updated in place.
import { LABEL, PROVIDERS } from "./config.mjs";

const BODY = "<!-- ai-review:body -->";
const ICONS = "https://raw.githubusercontent.com/taikoxyz/pr-ai-review/main/icons";
const MAX_REVIEW = 60_000; // GitHub allows 65,536 characters

export const marker = (provider) => `<!-- ai-review:${provider} -->`;

/** Keeps model output from notifying people or hiding text; code stays as it is. */
export function sanitize(text) {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, index) =>
      index % 2 ? part : part.replace(/@(?=[A-Za-z0-9])/g, "@\u200b").replaceAll("<!--", "&lt;!--"),
    )
    .join("");
}

export function render({ provider, label, notes = [], body }) {
  return [
    marker(provider),
    `## <img src="${ICONS}/${provider}.png" width="28" height="28" align="absmiddle" alt=""> ${label} Review`,
    ...notes.map((note) => `> ⚠️ ${note}`),
    BODY,
    ...(body ? [body] : []),
  ].join("\n\n");
}

/** Tells how to ask the other AIs for a review. */
function hint(others, fork) {
  if (!others.length) return "";
  const list = (items) => new Intl.ListFormat("en", { type: "disjunction" }).format(items);
  const labels = list(others.map((name) => `\`${LABEL}${name}\``));
  const commands = list(others.map((name) => `\`/review ${name}\``));
  // A label does nothing on a pull request from a fork.
  const how = fork ? `comment ${commands}` : `add the label ${labels}, or comment ${commands}`;
  const names = list(others.map((name) => PROVIDERS[name].label));
  return `---\n\n**Not satisfied with this review?** Ask ${names} for another one: ${how}. This needs write access.`;
}

export function renderReview({ provider, label, answer, sha, omitted, others = [], fork }) {
  const notes = [];
  let text = sanitize(answer.text);
  if (text.length > MAX_REVIEW) {
    text = text.slice(0, MAX_REVIEW);
    notes.push("The review was too long for a comment; the end is missing.");
  } else if (answer.truncated) {
    notes.push("The model reached its output limit; the end of the review is missing.");
  }
  if (omitted.length) {
    const more = omitted.length > 20 ? `, and ${omitted.length - 20} more` : "";
    const names = omitted.slice(0, 20).map((file) => `\`${file}\``).join(", ");
    notes.push(`Not reviewed: ${names}${more}.`);
  }
  const count = (n) => (n === undefined ? "?" : n.toLocaleString("en-US"));
  const footer = `<sub>\`${answer.model}\` · commit ${sha.slice(0, 7)} · ${count(answer.input)} tokens in, ${count(answer.output)} out · comment \`/review ${provider}\` to run it again</sub>`;
  return render({ provider, label, notes, body: [text, hint(others, fork), footer].filter(Boolean).join("\n\n") });
}

/** A failed run keeps the last review, and says that it is older. */
export function renderFailure({ provider, label, reason, sha, previous, others = [], fork }) {
  const old = previous?.split(BODY)[1]?.trim();
  const kept = old ? " The review below is from an earlier run." : "";
  return render({
    provider,
    label,
    notes: [`No review of commit ${sha.slice(0, 7)}: ${reason}${kept}`],
    body: old || hint(others, fork),
  });
}
