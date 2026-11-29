import { logger, task, wait } from "@trigger.dev/sdk";
import { checkHealth, type HealthResult } from "./health-check";
import { getRecentCommits, getRecentDeployments } from "./investigate";
import { diagnoseIncident, type Diagnosis } from "./diagnose";
import { postIncidentToSlack } from "./slack";

export type IncidentPayload = {
  incidentId: string;
  detectedAt: string;
  healthUrl: string;
  evidence: HealthResult[];
};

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

    // State 3: alerted. Slack now; phone push (ntfy) comes on Day 4.
    try {
      const posted = await postIncidentToSlack({
        incidentId: payload.incidentId,
        healthUrl: payload.healthUrl,
        diagnosis,
      });
      say("ALERTED", `Posted to Slack (channel ${posted.channel}, ts ${posted.ts})`);
    } catch (err) {
      say("ALERTED", `Slack post failed: ${err instanceof Error ? err.message : String(err)}`);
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

    say("ESCALATING", "Still down after 2 minutes (Day 4 adds escalation to the second device)");
    return { incidentId: payload.incidentId, finalState: "escalating", diagnosis };
  },
});