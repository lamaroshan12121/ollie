import { idempotencyKeys, logger, schedules, wait } from "@trigger.dev/sdk";
import { checkHealth, healthUrl, type HealthResult } from "./health-check";
import { incidentWorkflow } from "./incident";

export const healthMonitor = schedules.task({
  id: "health-monitor",
  cron: "* * * * *", // every minute
  retry: { maxAttempts: 1 }, // a monitor should never repeat itself
  run: async () => {
    const url = healthUrl();

    const first = await checkHealth(url);
    if (first.ok) {
      logger.info(`Healthy (${first.ms}ms)`);
      return { status: "healthy" };
    }

    logger.warn(`Check 1/3 failed: ${first.detail}`);
    const evidence: HealthResult[] = [first];

    // Two more tries, 15s apart, so a single blip doesn't wake anyone up
    for (let attempt = 2; attempt <= 3; attempt++) {
      await wait.for({ seconds: 15 });
      const result = await checkHealth(url);
      evidence.push(result);
      if (result.ok) {
        logger.info(`Recovered on check ${attempt}/3, treating as a blip`);
        return { status: "blip" };
      }
      logger.warn(`Check ${attempt}/3 failed: ${result.detail}`);
    }

    const incidentId = `inc-${new Date()
      .toISOString()
      .replace(/[-:.TZ]/g, "")
      .slice(0, 14)}`;

    // Global key = one outage, one incident, even though a new monitor run
    // starts every minute. Without scope "global" the key is per-run.
    const key = await idempotencyKeys.create("shop-down", { scope: "global" });

    const handle = await incidentWorkflow.trigger(
      { incidentId, detectedAt: new Date().toISOString(), healthUrl: url, evidence },
      { idempotencyKey: key, idempotencyKeyTTL: "10m" }
    );

    logger.error(`Incident opened: run ${handle.id}`);
    return { status: "incident", runId: handle.id };
  },
});