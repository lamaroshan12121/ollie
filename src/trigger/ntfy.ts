// Sends push notifications through ntfy.sh. The topic name is the "password",
// so it lives only in .env and is never logged or put in alert text.

export type Device = "phone" | "laptop";

function topicFor(device: Device): string {
  const topic = device === "phone" ? process.env.NTFY_TOPIC_PHONE : process.env.NTFY_TOPIC_LAPTOP;
  if (!topic) throw new Error(`NTFY_TOPIC_${device.toUpperCase()} is not set`);
  return topic;
}

export async function sendPush(
  device: Device,
  opts: { title: string; message: string; priority?: 1 | 2 | 3 | 4 | 5; tags?: string[]; click?: string }
): Promise<void> {
  // JSON publishing keeps non-ASCII text safe (headers would not).
  const res = await fetch("https://ntfy.sh/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      topic: topicFor(device),
      title: opts.title.slice(0, 120),
      message: opts.message.slice(0, 500),
      priority: opts.priority ?? 4,
      tags: opts.tags ?? ["rotating_light"],
      ...(opts.click ? { click: opts.click } : {}),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`ntfy ${device} push failed: HTTP ${res.status}`);
}
