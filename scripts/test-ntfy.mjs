// Run: node --env-file=.env scripts/test-ntfy.mjs
for (const [device, key] of [["phone", "NTFY_TOPIC_PHONE"], ["laptop", "NTFY_TOPIC_LAPTOP"]]) {
  const topic = process.env[key];
  if (!topic) { console.log(`${device}: ${key} missing in .env`); continue; }
  const res = await fetch("https://ntfy.sh/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic, title: `Ollie test (${device})`, message: `If you see this on your ${device}, ntfy works.`, priority: 4, tags: ["white_check_mark"] }),
  });
  console.log(`${device}: HTTP ${res.status} (topic length ${topic.length})`);
}
