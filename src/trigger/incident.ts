import { logger, task, wait } from "@trigger.dev/sdk";
import { checkHealth, type HealthResult } from "./health-check";
import { getRecentCommits, getRecentDeployments } from "./investigate";
import { diagnoseIncident, type Diagnosis } from "./diagnose";
import { postIncidentToSlack } from "./slack";
import { sendPush } from "./ntfy";

// How long a human has to respond before Ollie escalates to the laptop.
const ESCALATE_AFTER = "3m";

export type IncidentPayload = {
  incidentId: string;
  detectedAt: string;
  healthUrl: string;
  evidence: HealthResult[];
};

type Decision = { decision: "approve" | "dismiss"; userId: string };

export const incidentWorkflow = task({
  id: "incident-workflow",
  maxDuration: 900,
  retry: { maxAttempts: 1 }, // never repeat alerts by retrying
  run: async (payload: IncidentPayload) => {
    const say = (state: string, message: string) =>
      logger.info(`[${payload.incidentId}] ${state}: ${message}`);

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
    } catch (err) {
      say(
        "INVESTIGATING",
        `Investigation failed, alerting without a diagnosis: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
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
      say("ALERTED", `Posted to Slack (channel ${posted.channel}, ts ${posted.ts})`);
    } catch (err) {
      say("ALERTED", `Slack post failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // State 3a: phone push right away (never blocks the workflow).
    let escalated = false;
    const pushText = diagnosis
      ? `${diagnosis.summary} Likely cause: ${diagnosis.likelyCause}`
      : "Health checks failed 3 times. No diagnosis available.";
    try {
      await sendPush("phone", {
        title: "Ollie: shop is DOWN",
        message: `${pushText}${approvalTokenId ? " Approve or dismiss the rollback in Slack." : ""}`,
        priority: 5,
      });
      say("PUSHED", "Phone notified");
    } catch (err) {
      say("PUSHED", `Phone push failed, escalating to laptop now: ${err instanceof Error ? err.message : String(err)}`);
      await escalateToLaptop("Phone push failed");
    }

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
      } catch (err) {
        say("ESCALATED", `Laptop push failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // State 3b: wait for a human decision (up to ESCALATE_AFTER).
    if (approvalTokenId) {
      say("AWAITING_HUMAN", "Waiting for Approve or Dismiss in Slack");
      const result = await wait.forToken<Decision>(approvalTokenId);
      const decision = result.ok ? result.output?.decision : undefined;
      if (decision === "approve" || decision === "dismiss") {
        say(
          "DECISION",
          `${decision.toUpperCase()} by Slack user ${result.ok ? result.output.userId : "?"} (real rollback comes on Day 6)`
        );
      } else {
        // Timed out, or the token was completed with unexpected data.
        say("DECISION", `No valid decision (${result.ok ? "unexpected data" : "timed out"})`);
        await escalateToLaptop("No response to the phone alert");
      }
    }

    // State 4: watch for recovery, up to 6 checks, 20s apart
    for (let i = 1; i <= 6; i++) {
      await wait.for({ seconds: 20 });
      const result = await checkHealth(payload.healthUrl);
      say("WATCHING", `Check ${i}/6: ${result.ok ? "healthy" : "still down"}`);
      if (result.ok) {
        say("RESOLVED", "Service is healthy again");
        return { incidentId: payload.incidentId, finalState: "resolved", diagnosis };
      }
    }

    say("ESCALATING", "Still down after 2 minutes");
    await escalateToLaptop("Still down after 2 minutes of watching");
    return { incidentId: payload.incidentId, finalState: "escalating", diagnosis };
  },
});