export type CommitFile = { filename: string; status: string; patch: string };

export type Commit = {
  sha: string;
  message: string;
  author: string;
  date: string;
  files: CommitFile[];
};

export type Deployment = {
  id: string;
  url: string;
  state: string;
  target: string | null;
  createdAt: string;
  commitSha: string | null;
  commitMessage: string | null;
};

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set in .env`);
  return value;
}

// Last 3 commits on the watched branch, with the changed lines of each.
export async function getRecentCommits(): Promise<Commit[]> {
  const repo = need("GITHUB_REPO");
  const token = need("GITHUB_TOKEN");
  const branch = process.env.GITHUB_BRANCH || "main";
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "ollie-on-call",
  };

  const listRes = await fetch(
    `https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=3`,
    { headers, signal: AbortSignal.timeout(10000) }
  );
  if (!listRes.ok) throw new Error(`GitHub commit list failed: HTTP ${listRes.status}`);
  const list = (await listRes.json()) as { sha: string }[];

  const commits: Commit[] = [];
  for (const item of list) {
    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${item.sha}`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`GitHub commit detail failed: HTTP ${res.status}`);
    const full = (await res.json()) as any;
    commits.push({
      sha: String(full.sha),
      message: String(full.commit?.message ?? "").slice(0, 300),
      author: String(full.commit?.author?.name ?? "unknown"),
      date: String(full.commit?.author?.date ?? ""),
      files: (full.files ?? []).slice(0, 5).map((f: any) => ({
        filename: String(f.filename),
        status: String(f.status),
        patch: String(f.patch ?? "").slice(0, 1500),
      })),
    });
  }
  return commits;
}

// Last 8 deployments of the demo-shop project.
export async function getRecentDeployments(): Promise<Deployment[]> {
  const token = need("VERCEL_TOKEN");
  const params = new URLSearchParams({ projectId: need("VERCEL_PROJECT_ID"), limit: "8" });
  if (process.env.VERCEL_TEAM_ID) params.set("teamId", process.env.VERCEL_TEAM_ID);

  const res = await fetch(`https://api.vercel.com/v6/deployments?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Vercel deployments failed: HTTP ${res.status}`);
  const data = (await res.json()) as { deployments?: any[] };

  return (data.deployments ?? []).map((d) => ({
    id: String(d.uid),
    url: String(d.url),
    state: String(d.state ?? d.readyState ?? "UNKNOWN"),
    target: d.target ? String(d.target) : null,
    createdAt: new Date(d.created).toISOString(),
    commitSha: d.meta?.githubCommitSha ? String(d.meta.githubCommitSha) : null,
    commitMessage: d.meta?.githubCommitMessage
      ? String(d.meta.githubCommitMessage).slice(0, 200)
      : null,
  }));
}