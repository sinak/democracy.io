// A small GitHub Issues client for the triage job. Issues go to a private repo
// (TRIAGE_REPO) using a fine-grained token that can only read and write
// issues there (TRIAGE_GITHUB_TOKEN).
export interface GitHubConfig {
  token?: string;
  /** "owner/name" */
  repo?: string;
  fetchImpl?: typeof fetch;
}

export interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  closed_at: string | null;
  /** Why it was closed: "completed" (fixed or done), "not_planned" (won't fix, duplicate) or null. */
  state_reason?: "completed" | "not_planned" | "reopened" | null;
  labels: Array<{ name: string }>;
}

export class GitHubError extends Error {}

export function githubConfigured(cfg: GitHubConfig): cfg is Required<Pick<GitHubConfig, "token" | "repo">> & GitHubConfig {
  return Boolean(cfg.token && cfg.repo && /^[\w.-]+\/[\w.-]+$/.test(cfg.repo));
}

/** Whether the repo is private. Checked before filing, and cached per Worker instance. */
const privacy = new Map<string, boolean>();
export async function repoIsPrivate(cfg: GitHubConfig): Promise<boolean> {
  if (!githubConfigured(cfg)) return false;
  if (!privacy.has(cfg.repo)) privacy.set(cfg.repo, (await gh<{ private?: boolean }>(cfg, "GET", "")).private === true);
  return privacy.get(cfg.repo)!;
}

async function gh<T>(cfg: GitHubConfig, method: string, path: string, body?: unknown): Promise<T> {
  if (!githubConfigured(cfg)) throw new GitHubError("GitHub triage is not configured.");
  const res = await (cfg.fetchImpl ?? fetch)(`https://api.github.com/repos/${cfg.repo}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${cfg.token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "democracy.io-triage",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  }).catch((e: Error) => {
    throw new GitHubError(`GitHub request failed: ${e.name}`);
  });
  if (!res.ok) throw new GitHubError(`GitHub ${method} ${path.split("?")[0]} returned ${res.status}`);
  return (await res.json()) as T;
}

export async function createIssue(cfg: GitHubConfig, issue: { title: string; body: string; labels: string[] }): Promise<number> {
  const out = await gh<{ number: number }>(cfg, "POST", "/issues", { ...issue, title: issue.title.slice(0, 200), body: issue.body.slice(0, 60_000) });
  return out.number;
}

export async function commentOnIssue(cfg: GitHubConfig, number: number, body: string): Promise<void> {
  await gh(cfg, "POST", `/issues/${number}/comments`, { body: body.slice(0, 60_000) });
}

export async function getIssue(cfg: GitHubConfig, number: number): Promise<Issue> {
  return gh<Issue>(cfg, "GET", `/issues/${number}`);
}

export async function setIssueState(cfg: GitHubConfig, number: number, state: "open" | "closed", stateReason?: "completed" | "not_planned" | "reopened"): Promise<void> {
  await gh(cfg, "PATCH", `/issues/${number}`, { state, ...(stateReason ? { state_reason: stateReason } : {}) });
}

/** Open issues with a label, newest first (first 100; pull requests excluded). */
export async function openIssues(cfg: GitHubConfig, label: string): Promise<Issue[]> {
  const list = await gh<Array<Issue & { pull_request?: unknown }>>(cfg, "GET", `/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100&sort=created&direction=desc`);
  return list.filter((i) => !i.pull_request);
}

/** Issues with a label closed since a time (ISO), newest first (first 100; pull requests excluded). */
export async function closedIssuesSince(cfg: GitHubConfig, label: string, since: string): Promise<Issue[]> {
  const list = await gh<Array<Issue & { pull_request?: unknown }>>(
    cfg,
    "GET",
    `/issues?state=closed&labels=${encodeURIComponent(label)}&since=${encodeURIComponent(since)}&per_page=100&sort=updated&direction=desc`,
  );
  return list.filter((i) => !i.pull_request);
}

/** An issue's comments, oldest first (first 100). */
export async function issueComments(cfg: GitHubConfig, number: number): Promise<Array<{ body: string | null }>> {
  return gh<Array<{ body: string | null }>>(cfg, "GET", `/issues/${number}/comments?per_page=100`);
}
