import { logger, task, wait } from "@trigger.dev/sdk";
import { checkHealth, type HealthResult } from "./health-check";

export type IncidentPayload = {
  incidentId: string;
  detectedAt: string;
  healthUrl: string;
  evidence: HealthResult[];
};

export const incidentWorkflow = task({
  id: "incident-workflow",
  maxDuration: 900,
  run: async (payload: IncidentPayload) => {
    const say = (state: string, message: string) =>
      logger.info(`[${payload.incidentId}] ${state}: ${message}`);

    // State 1: detected
    say("DETECTED", `Health check failed 3 times in a row at ${payload.healthUrl}`);
    say("DETECTED", `Last response: ${payload.evidence[payload.evidence.length - 1].detail}`);

    // State 2: investigating (Day 3 replaces this with GitHub + Vercel + Gemini)
    say("INVESTIGATING", "Looking at recent commits and deployments... (fake for now)");
    await wait.for({ seconds: 3 });

    // State 3: alerted (Day 4 replaces this with ntfy + Slack)
    say("ALERTED", "FAKE ALERT: would push to phone and laptop now");

    // State 4: watch for recovery, up to 6 checks, 20s apart
    for (let i = 1; i <= 6; i++) {
      await wait.for({ seconds: 20 });
      const result = await checkHealth(payload.healthUrl);
      say("WATCHING", `Check ${i}/6: ${result.ok ? "healthy" : "still down"}`);
      if (result.ok) {
        say("RESOLVED", "Service is healthy again");
        return { incidentId: payload.incidentId, finalState: "resolved" };
      }
    }

    say("ESCALATING", "Still down after 2 minutes (Day 4 adds escalation to the second device)");
    return { incidentId: payload.incidentId, finalState: "escalating" };
  },
});