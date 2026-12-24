// One comment per AI on each pull request, updated in place.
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
    `## <img src="${ICONS}/${provider}.png" width="28" height="28" align="absmiddle" alt=""> AI review: ${label}`,
    ...notes.map((note) => `> ⚠️ ${note}`),
    BODY,
    ...(body ? [body] : []),
  ].join("\n\n");
}

export function renderReview({ provider, label, answer, sha, omitted }) {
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
  return render({ provider, label, notes, body: `${text}\n\n${footer}` });
}

/** A failed run keeps the last review, and says that it is older. */
export function renderFailure({ provider, label, reason, sha, previous }) {
  const old = previous?.split(BODY)[1]?.trim();
  const kept = old ? " The review below is from an earlier run." : "";
  return render({
    provider,
    label,
    notes: [`No review of commit ${sha.slice(0, 7)}: ${reason}${kept}`],
    body: old,
  });
}
