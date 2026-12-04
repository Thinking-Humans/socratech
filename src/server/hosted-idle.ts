/**
 * Hosted idle stop (owner, 2026-12-04). Fly's proxy auto-stop counts
 * connections only, but agent turns, jobs and plugin workers keep running
 * after the browser goes away. So the app stops ITSELF: when no window is
 * open (no /api/events stream) and nothing is running for LH_IDLE_STOP_MINUTES
 * (default 15), it exits 0. The machine's restart policy is "on-failure",
 * so a clean exit stops it; the gateway starts it again on the next request.
 */
import { activityFeed } from "./observability.ts";
import { openEventStreams } from "./events-stream.ts";
import { runningTurnCount } from "./turn-runs.ts";
import { isHosted } from "../core/hosted.ts";

export interface IdleProbe {
	windows(): number;
	turns(): number;
	background(): number;
}

const liveProbe: IdleProbe = {
	windows: openEventStreams,
	turns: runningTurnCount,
	background() {
		const feed = activityFeed();
		return feed.jobs.length + feed.pluginWorkers.length + feed.extractions.length;
	},
};

/** Pure decision: the time the app went idle (or null while busy). */
export function nextIdleSince(probe: IdleProbe, idleSince: number | null, now: number): number | null {
	const busy = probe.windows() > 0 || probe.turns() > 0 || probe.background() > 0;
	if (busy) return null;
	return idleSince ?? now;
}

export function idleStopMinutes(env: Record<string, string | undefined>): number {
	const raw = Number(env.LH_IDLE_STOP_MINUTES);
	return Number.isFinite(raw) && raw > 0 ? raw : 15;
}

interface IdleGlobal { __lhIdleTimer?: ReturnType<typeof setInterval> }

/** Started once from instrumentation in hosted mode only. */
export function startHostedIdleStop(opts: { env?: Record<string, string | undefined>; probe?: IdleProbe; exit?: () => void; tickMs?: number } = {}): void {
	const env = opts.env ?? process.env;
	if (!isHosted(env)) return;
	const g = globalThis as typeof globalThis & IdleGlobal;
	if (g.__lhIdleTimer) return;
	const limit = idleStopMinutes(env) * 60_000;
	const probe = opts.probe ?? liveProbe;
	const exit = opts.exit ?? (() => process.exit(0));
	let idleSince: number | null = null;
	g.__lhIdleTimer = setInterval(() => {
		try {
			const now = Date.now();
			idleSince = nextIdleSince(probe, idleSince, now);
			if (idleSince !== null && now - idleSince >= limit) {
				console.log(`[hosted] idle for ${idleStopMinutes(env)} min, stopping`);
				clearInterval(g.__lhIdleTimer);
				g.__lhIdleTimer = undefined;
				exit();
			}
		} catch (error) {
			// A probe failure must never stop the machine: count it as busy.
			idleSince = null;
			console.error("[hosted] idle probe failed:", error);
		}
	}, opts.tickMs ?? 30_000);
	g.__lhIdleTimer.unref?.();
}
