import { logger, task, wait } from "@trigger.dev/sdk";
import { checkHealth, type HealthResult } from "./health-check";
import { getRecentCommits, getRecentDeployments } from "./investigate";
import { diagnoseIncident, type Diagnosis } from "./diagnose";
import { esc, postIncidentToSlack, postSlackThread } from "./slack";
import { sendPush } from "./ntfy";
import { rollbackTo } from "./rollback";

// How long a human has to respond before Ollie escalates to the laptop.
// Keep in step with APPROVAL_WINDOW_SECONDS in ollie-web's Slack route.
const ESCALATE_AFTER = "3m";

export type IncidentPayload = {
  incidentId: string;
  detectedAt: string;
  healthUrl: string;
  evidence: HealthResult[];
};

type Decision = { decision: "approve" | "dismiss"; userId: string };

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-AU", { timeZone: "Australia/Sydney", hour12: false });

export const incidentWorkflow = task({
  id: "incident-workflow",
  maxDuration: 900,
  retry: { maxAttempts: 1 }, // never repeat alerts by retrying
  run: async (payload: IncidentPayload) => {
    const say = (state: string, message: string) =>
      logger.info(`[${payload.incidentId}] ${state}: ${message}`);

    // Timeline for the final Slack report.
    const events: { at: number; text: string }[] = [];
    const mark = (text: string) => events.push({ at: Date.now(), text });
    const detectedMs = Date.parse(payload.detectedAt) || Date.now();
    events.push({ at: detectedMs, text: "Shop detected down (3 failed checks)" });

    let slackTs: string | undefined;
    const thread = async (text: string) => {
      if (!slackTs) return;
      try {
        await postSlackThread(slackTs, text);
      } catch (err) {
        say("SLACK", `Thread post failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    // State 1: detected
    say("DETECTED", `Health check failed 3 times in a row at ${payload.healthUrl}`);

    // State 2: investigating. Failures here must never stop the alert.
    let diagnosis: Diagnosis | null = null;
    try {
      say("INVESTIGATING", "Reading recent commits and deployments");
      const [commits, deployments] = await Promise.all([
        getRecentCommits(),
        getRecentDeployments(),
      ]);
      say("INVESTIGATING", `Found ${commits.length} commits and ${deployments.length} deployments`);

      diagnosis = await diagnoseIncident({ health: payload.evidence, commits, deployments });
      say("DIAGNOSED", JSON.stringify(diagnosis));
      mark(
        `Diagnosed (${diagnosis.confidence} confidence), suspect commit ${
          diagnosis.suspectCommitSha ? diagnosis.suspectCommitSha.slice(0, 7) : "none"
        }`
      );
    } catch (err) {
      say(
        "INVESTIGATING",
        `Investigation failed, alerting without a diagnosis: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      mark("Investigation failed, alerted without a diagnosis");
    }

    // State 3: alerted. If a rollback is recommended, the Slack buttons
    // will complete this waitpoint token.
    let approvalTokenId: string | undefined;
    try {
      if (diagnosis?.rollbackRecommended) {
        const approval = await wait.createToken({ timeout: ESCALATE_AFTER });
        approvalTokenId = approval.id;
      }
      const posted = await postIncidentToSlack({
        incidentId: payload.incidentId,
        healthUrl: payload.healthUrl,
        diagnosis,
        approvalTokenId,
      });
      slackTs = posted.ts;
      say("ALERTED", `Posted to Slack (channel ${posted.channel}, ts ${posted.ts})`);
      mark("Alert posted to Slack");
    } catch (err) {
      say("ALERTED", `Slack post failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // State 3a: phone push right away (never blocks the workflow).
    let escalated = false;
    const pushText = diagnosis
      ? `${diagnosis.summary} Likely cause: ${diagnosis.likelyCause}`
      : "Health checks failed 3 times. No diagnosis available.";

    async function escalateToLaptop(reason: string) {
      if (escalated) return;
      escalated = true;
      try {
        await sendPush("laptop", {
          title: "Ollie ESCALATION: shop still needs a human",
          message: `${reason}. ${pushText}`,
          priority: 5,
          tags: ["sos"],
        });
        say("ESCALATED", `Laptop notified (${reason})`);
        mark(`Escalated to laptop: ${reason}`);
      } catch (err) {
        say("ESCALATED", `Laptop push failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    try {
      await sendPush("phone", {
        title: "Ollie: shop is DOWN",
        message: `${pushText}${approvalTokenId ? " Approve or dismiss the rollback in Slack." : ""}`,
        priority: 5,
      });
      say("PUSHED", "Phone notified");
      mark("Phone notified");
    } catch (err) {
      say("PUSHED", `Phone push failed, escalating to laptop now: ${err instanceof Error ? err.message : String(err)}`);
      await escalateToLaptop("Phone push failed");
    }

    // State 3b: wait for a human decision (up to ESCALATE_AFTER).
    let rolledBack = false;
    if (approvalTokenId) {
      say("AWAITING_HUMAN", "Waiting for Approve or Dismiss in Slack");
      const result = await wait.forToken<Decision>(approvalTokenId);
      const decision = result.ok ? result.output?.decision : undefined;
      const userId = result.ok ? String(result.output?.userId ?? "?") : "?";

      if (decision === "approve") {
        say("DECISION", `APPROVE by Slack user ${userId}`);
        mark(`Rollback approved by Slack user ${userId}`);

        // State 3c: roll back (dry run unless ROLLBACK_DRY_RUN=false).
        const target = diagnosis?.rollbackTargetDeploymentId;
        if (!target) {
          mark("No rollback target available");
          await thread("Approved, but there is no safe rollback target. A human needs to fix this.");
        } else {
          try {
            const r = await rollbackTo(target, payload.incidentId);
            const what = r.commitMessage ? ` ("${r.commitMessage}")` : "";
            if (r.mode === "dry-run") {
              say("ROLLBACK", `DRY RUN: would roll production back to ${r.deploymentId}`);
              mark(`DRY RUN: would roll back to ${r.url}`);
              await thread(
                `*Dry run:* I would have rolled production back to \`${esc(r.url)}\`${esc(what)}. Nothing was changed. Set ROLLBACK_DRY_RUN=false to make it real.`
              );
            } else {
              rolledBack = true;
              say("ROLLBACK", `Production rolled back to ${r.deploymentId}`);
              mark(`Rolled production back to ${r.url}`);
              await thread(`*Rolled back.* Production now points at \`${esc(r.url)}\`${esc(what)}. Checking that the shop recovers.`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            say("ROLLBACK", `Failed: ${msg}`);
            mark(`Rollback failed: ${msg}`);
            await thread(`*Rollback failed:* ${esc(msg)}. A human needs to take over.`);
            await escalateToLaptop("Rollback failed");
          }
        }
      } else if (decision === "dismiss") {
        say("DECISION", `DISMISS by Slack user ${userId}`);
        mark(`Rollback dismissed by Slack user ${userId}`);
      } else {
        // Timed out, or the token was completed with unexpected data.
        say("DECISION", `No valid decision (${result.ok ? "unexpected data" : "timed out"})`);
        mark("No decision in time");
        await escalateToLaptop("No response to the phone alert");
      }
    }

    // State 4: watch for recovery, up to 6 checks, 20s apart
    let recovered = false;
    for (let i = 1; i <= 6; i++) {
      await wait.for({ seconds: 20 });
      const result = await checkHealth(payload.healthUrl);
      say("WATCHING", `Check ${i}/6: ${result.ok ? "healthy" : "still down"}`);
      if (result.ok) {
        recovered = true;
        say("RESOLVED", "Service is healthy again");
        mark(rolledBack ? "Shop healthy again after the rollback" : "Shop healthy again");
        break;
      }
    }

    if (!recovered) {
      say("ESCALATING", "Still down after 2 minutes");
      mark("Still down after 2 minutes of watching");
      await escalateToLaptop("Still down after 2 minutes of watching");
    }

    // Final report: one Slack message saying what happened.
    const outcome = recovered
      ? `Resolved. Shop healthy again ${Math.round((Date.now() - detectedMs) / 1000)}s after detection.`
      : "Not resolved. A human needs to take over.";
    const lines = events.map((e) => `${clock(e.at)}  ${e.text}`).join("\n");
    await thread(
      `*Incident report: ${esc(payload.incidentId)}*\n*Outcome:* ${outcome}\n*Likely cause:* ${esc(
        diagnosis?.likelyCause ?? "unknown"
      )}\n*Timeline (Sydney time)*\n\`\`\`${esc(lines)}\`\`\``
    );

    return {
      incidentId: payload.incidentId,
      finalState: recovered ? "resolved" : "escalating",
      diagnosis,
    };
  },
});
