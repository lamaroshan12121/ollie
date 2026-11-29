export type HealthResult = {
  ok: boolean;
  httpStatus: number | null;
  detail: string;
  ms: number;
  checkedAt: string;
};

export function healthUrl(): string {
  const url = process.env.HEALTH_URL;
  if (!url) {
    throw new Error(
      "HEALTH_URL is not set. Add it to .env (local) or the trigger.dev dashboard."
    );
  }
  return url;
}

// One health check. Never throws: a failed check is a result, not a crash.
export async function checkHealth(url: string): Promise<HealthResult> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();

    let appSaysOk = false;
    try {
      appSaysOk = JSON.parse(text).status === "ok";
    } catch {
      appSaysOk = false;
    }

    return {
      ok: res.status === 200 && appSaysOk,
      httpStatus: res.status,
      detail: text.slice(0, 300),
      ms: Date.now() - started,
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      detail: err instanceof Error ? err.message : String(err),
      ms: Date.now() - started,
      checkedAt,
    };
  }
}