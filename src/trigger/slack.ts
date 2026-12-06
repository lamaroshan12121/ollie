import type { Diagnosis } from "./diagnose";

// Slack treats <, > and & as markup. Escape them so untrusted text
// (from commits, logs, or the AI) can never create a @channel ping or a link.
function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function postIncidentToSlack(input: {
  incidentId: string;
  healthUrl: string;
  diagnosis: Diagnosis | null;
  approvalTokenId?: string; // waitpoint token the buttons will complete
  roomUrl?: string; // signed link to the incident room page
}): Promise<{ channel: string; ts: string }> {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_CHANNEL_ID;
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set in .env");
  if (!channel) throw new Error("SLACK_CHANNEL_ID is not set in .env");

  const { incidentId, healthUrl, diagnosis, approvalTokenId, roomUrl } = input;

  const blocks: unknown[] = [
    {
      type: "header",
      text: { type: "plain_text", text: `Incident ${incidentId}: shop is down` },
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: `Health check failing at ${esc(healthUrl)}` },
    },
  ];

  if (diagnosis) {
    blocks.push(
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Diagnosis (${diagnosis.confidence} confidence)*\n${esc(diagnosis.summary)}`,
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*Likely cause*\n${esc(diagnosis.likelyCause)}` },
      },
      {
        type: "section",
        fields: [
          {
            type: "mrkdwn",
            text: `*Suspect commit*\n${diagnosis.suspectCommitSha ? diagnosis.suspectCommitSha.slice(0, 7) : "none"}`,
          },
          {
            type: "mrkdwn",
            text: `*Rollback recommended*\n${diagnosis.rollbackRecommended ? "yes" : "no"}`,
          },
        ],
      }
    );
  } else {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: "No diagnosis available. Investigate manually." },
    });
  }

  if (roomUrl) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `<${roomUrl}|Open incident room>` },
    });
  }

  if (approvalTokenId) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Approve rollback" },
          style: "danger",
          action_id: "ollie_approve",
          value: approvalTokenId,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Dismiss" },
          action_id: "ollie_dismiss",
          value: approvalTokenId,
        },
      ],
    });
  }

  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      channel,
      text: `Incident ${incidentId}: shop is down`, // fallback for notifications
      blocks,
    }),
    signal: AbortSignal.timeout(10000),
  });

  const data = (await res.json()) as { ok: boolean; error?: string; ts?: string; channel?: string };
  if (!data.ok) throw new Error(`Slack post failed: ${data.error ?? `HTTP ${res.status}`}`);
  return { channel: String(data.channel), ts: String(data.ts) };
}
// Posts a plain follow-up inside the incident's Slack thread.
// Callers must pass text that is already escaped with esc() where needed.
export async function postSlackThread(threadTs: string, text: string): Promise<void> {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_CHANNEL_ID;
  if (!token || !channel) throw new Error("SLACK_BOT_TOKEN or SLACK_CHANNEL_ID is not set");
  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel, thread_ts: threadTs, text, reply_broadcast: true }),
    signal: AbortSignal.timeout(10000),
  });
  const data = (await res.json()) as { ok: boolean; error?: string };
  if (!data.ok) throw new Error(`Slack thread post failed: ${data.error ?? `HTTP ${res.status}`}`);
}

export { esc };
