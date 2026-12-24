import { appendFileSync } from "node:fs";

export class GitHubError extends Error {}

export function createGitHub({ token, repo, baseUrl = "https://api.github.com" }) {
  async function request(method, path, { body, accept = "application/vnd.github+json" } = {}) {
    let response;
    try {
      response = await fetch(`${baseUrl}/repos/${repo}/${path}`, {
        method,
        headers: {
          accept,
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "ai-review",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new GitHubError(`GitHub API: ${method} ${path}: ${error.message}`);
    }
    if (!response.ok) {
      const error = new GitHubError(`GitHub API: ${method} ${path}: HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return accept.includes("raw") ? response.text() : response.json();
  }

  async function all(path, maxPages = 30) {
    const items = [];
    for (let page = 1; page <= maxPages; page++) {
      const batch = await request("GET", `${path}?per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items;
  }

  return {
    pull: (number) => request("GET", `pulls/${number}`),
    files: (number) => all(`pulls/${number}/files`),
    comments: (number) => all(`issues/${number}/comments`),
    createComment: (number, body) =>
      request("POST", `issues/${number}/comments`, { body: { body } }),
    updateComment: (id, body) => request("PATCH", `issues/comments/${id}`, { body: { body } }),
    permission: async (user) =>
      (await request("GET", `collaborators/${encodeURIComponent(user)}/permission`)).permission,
    file: (path, ref) =>
      request(
        "GET",
        `contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
        { accept: "application/vnd.github.raw+json" },
      ),
  };
}

const escapeData = (text) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

export const notice = (text) => console.log(`::notice title=AI review::${escapeData(text)}`);
export const warning = (text) => console.log(`::warning title=AI review::${escapeData(text)}`);

export function append(file, text) {
  if (file) appendFileSync(file, `${text}\n`);
}
