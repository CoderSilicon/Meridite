/**
 * Keep-alive ping — designed to run as a scheduled Cron Job (e.g. Render Cron).
 *
 * Render free web services spin down after ~15 minutes without inbound traffic.
 * This makes one request to the service's /alive endpoint every 15 minutes so
 * the instance stays warm. No dependencies; Node 18+ (global fetch).
 *
 *   TARGET_URL=https://meridite.onrender.com node cron/keep-alive.mjs
 */
const target = (process.env.TARGET_URL ?? process.env.SELF_URL ?? "http://127.0.0.1:3000")
	.replace(/\/+$/, "");
const path = process.env.HEALTH_PATH ?? "/alive";

const url = `${target}${path}`;

try {
	const res = await fetch(url, { method: "GET" });
	const body = await res.text();
	console.log(`[keep-alive] ${res.status} ${url} ${body.slice(0, 80)}`);
	if (!res.ok) {
		console.error(`[keep-alive] unexpected status ${res.status}`);
		process.exit(1);
	}
} catch (err) {
	console.error(`[keep-alive] request failed: ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
}
