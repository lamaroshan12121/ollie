// Rolls production back to a previous deployment through the Vercel API.
// SAFE BY DEFAULT: unless ROLLBACK_DRY_RUN=false in .env, nothing is changed.
// The target must be a READY production deployment of the right project.

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set in .env`);
  return v;
}

export type RollbackResult = {
  mode: "dry-run" | "executed";
  deploymentId: string;
  url: string;
  commitMessage: string | null;
};

export async function rollbackTo(deploymentId: string, incidentId: string): Promise<RollbackResult> {
  if (!/^dpl_[A-Za-z0-9]+$/.test(deploymentId)) {
    throw new Error("Rollback target is not a valid deployment id");
  }
  const token = need("VERCEL_TOKEN");
  const projectId = need("VERCEL_PROJECT_ID");
  const headers = { Authorization: `Bearer ${token}` };

  const team = new URLSearchParams();
  if (process.env.VERCEL_TEAM_ID) team.set("teamId", process.env.VERCEL_TEAM_ID);

  // 1. Check the target before touching anything.
  const check = await fetch(
    `https://api.vercel.com/v13/deployments/${deploymentId}?${team}`,
    { headers, signal: AbortSignal.timeout(10000) }
  );
  if (!check.ok) throw new Error(`Could not look up the rollback target (HTTP ${check.status})`);
  const d = (await check.json()) as {
    readyState?: string;
    target?: string | null;
    projectId?: string;
    url?: string;
    meta?: { githubCommitMessage?: string };
  };
  if (d.projectId !== projectId) throw new Error("Rollback target belongs to a different project");
  if (d.target !== "production") throw new Error("Rollback target is not a production deployment");
  if (d.readyState !== "READY") throw new Error(`Rollback target is not ready (${d.readyState})`);

  const base = {
    deploymentId,
    url: d.url ?? "unknown",
    commitMessage: d.meta?.githubCommitMessage?.split("\n")[0]?.slice(0, 120) ?? null,
  };

  // 2. Dry run unless explicitly switched off.
  if (process.env.ROLLBACK_DRY_RUN !== "false") return { mode: "dry-run", ...base };

  // 3. Do it.
  const params = new URLSearchParams(team);
  params.set("description", `Ollie rollback for ${incidentId}`.slice(0, 200));
  const res = await fetch(
    `https://api.vercel.com/v1/projects/${projectId}/rollback/${deploymentId}?${params}`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15000),
    }
  );
  if (!res.ok) {
    const hint =
      res.status === 402
        ? " (the Hobby plan only allows rolling back to the previous production deployment)"
        : "";
    throw new Error(`Vercel rollback failed: HTTP ${res.status}${hint}`);
  }
  return { mode: "executed", ...base };
}
