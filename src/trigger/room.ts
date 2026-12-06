import { createHmac } from "node:crypto";

// Builds the signed link to the incident room page for one workflow run.
// The key is an HMAC of the run id, so the page only works for links Ollie
// created. It reuses SLACK_SIGNING_SECRET (already on both sides), with a
// "incident-room:" prefix so it can never be confused with a Slack signature.
export function roomKey(runId: string, secret: string): string {
  return createHmac("sha256", secret).update(`incident-room:${runId}`).digest("hex");
}

export function roomUrl(runId: string): string | undefined {
  const base = process.env.OLLIE_WEB_URL;
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (!base || !secret) return undefined;
  return `${base.replace(/\/$/, "")}/incident/${runId}?k=${roomKey(runId, secret)}`;
}
