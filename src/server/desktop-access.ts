import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { HOSTED_FEATURE_MESSAGES, hostedRefusedFeature, isHosted } from "../core/hosted.ts";

/** Browser-only mode: `next dev` / `next start` without the desktop shell's
 * per-launch secret. */
export function browserOnlyMode(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_DESKTOP_SERVER !== "1" && !env.LH_DESKTOP_API_SECRET;
}

/** Hosted mode's capability (owner, 2026-12-04): the container has no public
 * ingress; only the gateway reaches it and adds this per-machine secret to
 * every request. The gateway owns sign-in and the cross-site check at the
 * public edge, where the real scheme and Origin are visible. */
export const GATEWAY_HEADER = "x-socratech-gateway";

/** Hosted boot check: a misconfigured container must not start serving. */
export function hostedConfigProblems(env: Record<string, string | undefined> = process.env): string[] {
	if (!isHosted(env)) return [];
	const problems: string[] = [];
	if ((env.LH_GATEWAY_SECRET?.length ?? 0) < 64) problems.push("LH_GATEWAY_SECRET must be at least 64 characters");
	if (!hostedPublicOrigin(env)) problems.push("LH_PUBLIC_ORIGIN must be an http(s) origin");
	if (env.LH_DESKTOP_SERVER === "1" || env.LH_DESKTOP_API_SECRET) problems.push("LH_HOSTED cannot be combined with the desktop shell");
	return problems;
}

export function gatewayAuthorized(headers: Headers, env: Record<string, string | undefined> = process.env): boolean {
	const expected = env.LH_GATEWAY_SECRET;
	if (!expected || expected.length < 64) return false;
	const supplied = headers.get(GATEWAY_HEADER);
	if (!supplied) return false;
	const actual = Buffer.from(supplied);
	const wanted = Buffer.from(expected);
	return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** The public origin the learner's browser uses in hosted mode
 * (LH_PUBLIC_ORIGIN, e.g. https://app.thinkinghumans.world). Behind the
 * gateway the container sees plain http and an internal Host. */
function hostedPublicOrigin(env: Record<string, string | undefined>): string | undefined {
	if (!isHosted(env) || !env.LH_PUBLIC_ORIGIN) return;
	try {
		const url = new URL(env.LH_PUBLIC_ORIGIN);
		return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
	} catch { return; }
}

/** Per-launch desktop HTTP capability. This is not an OS-user malware
 * boundary and is not an OAuth credential. Browser-only mode is checked by
 * browserAPIRefusal instead. */
export function desktopAPIAuthorized(
	headers: Headers,
	env: Record<string, string | undefined> = process.env,
): boolean {
	const expected = env.LH_DESKTOP_API_SECRET;
	if (browserOnlyMode(env)) return true;
	if (!expected || expected.length < 64) return false;
	const supplied = headers.get("x-learnharness-desktop");
	if (!supplied) return false;
	const actual = Buffer.from(supplied);
	const wanted = Buffer.from(expected);
	return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Same-origin browser controls, not user authentication. Web/dev deliberately
 * retains the existing shared-server/API-key trust model. Never trust forwarded
 * origins or add CORS grants here. A public deployment needs its own access gate. */
export function subscriptionRequestOrigin(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (isHosted(env)) return hostedPublicOrigin(env);
	try {
		const url = new URL(request.url);
		const host = request.headers.get("host") ?? url.host;
		const addressed = new URL(`${url.protocol}//${host}`);
		if (!["http:", "https:"].includes(addressed.protocol) || addressed.username || addressed.password || addressed.pathname !== "/" || addressed.search || addressed.hash) return;
		return addressed.origin;
	} catch { return; }
}

/** DNS rebinding needs an attacker-owned DNS name, so localhost names and IP
 * literals are always safe. Any other name must be listed in LH_ALLOWED_HOSTS
 * (comma-separated, case-insensitive, port ignored). */
export function browserHostAllowed(host: string | null, env: Record<string, string | undefined> = process.env): boolean {
	if (!host) return false;
	let hostname: string;
	try {
		hostname = new URL(`http://${host}`).hostname.toLowerCase();
	} catch {
		return false;
	}
	if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
	if (isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) return true;
	const allowed = (env.LH_ALLOWED_HOSTS ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
	return allowed.includes(hostname);
}

/** Shared by Proxy and the streamed document route that deliberately bypasses
 * Proxy's truncated body clone. Check before any route-specific work. */
export function apiRequestRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (isHosted(env)) {
		if (!gatewayAuthorized(request.headers, env)) return "Sign in at the Socratech web app.";
		const feature = hostedRefusedFeature(new URL(request.url).pathname, env);
		if (feature) return HOSTED_FEATURE_MESSAGES[feature];
		// The gateway checks too; this keeps the app safe if it ever forwards
		// a cross-site write. The Host check is the gateway's (internal Host here).
		return crossSiteWriteRefusal(request, env);
	}
	if (browserOnlyMode(env)) return browserAPIRefusal(request, env);
	if (!desktopAPIAuthorized(request.headers, env)) return "Desktop API access requires the trusted LearnHarness window.";
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Browser-only API gate: a Host check against DNS rebinding and a
 * cross-site check on writes. Writes without Origin or Sec-Fetch-Site come
 * from non-browser clients and are allowed. Returns the refusal, if any. */
export function browserAPIRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (!browserHostAllowed(request.headers.get("host") ?? new URL(request.url).host, env)) {
		return "This host name is not allowed. Use localhost or an IP address, or add the name to LH_ALLOWED_HOSTS.";
	}
	return crossSiteWriteRefusal(request, env);
}

function crossSiteWriteRefusal(request: Request, env: Record<string, string | undefined>): string | undefined {
	if (READ_METHODS.has(request.method.toUpperCase())) return;
	const site = request.headers.get("sec-fetch-site");
	const origin = request.headers.get("origin");
	if ((site !== null && site !== "same-origin") || (origin !== null && origin !== subscriptionRequestOrigin(request, env))) {
		return "Cross-site requests to the LearnHarness API are not allowed.";
	}
}
