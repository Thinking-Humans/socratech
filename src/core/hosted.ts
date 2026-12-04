/**
 * Hosted mode (owner, 2026-12-04): the multi-user web app at
 * app.thinkinghumans.world runs one Socratech container per user behind a
 * gateway (hosted/gateway). `LH_HOSTED=1` switches the app into it.
 *
 * Pure: callers pass the env (server) or the boot flag (browser). The
 * features below are refused on the server and hidden in the UI.
 */

export type HostedFeature =
	| "code" // Python/C++ cells, kernels, marimo check ("not now", owner 2026-12-04)
	| "accelerators" // RunPod/Modal kernels: they feed code cells
	| "hyperframes-video" // server-rendered HyperFrames video (Chromium, ffmpeg, Python Kokoro)
	| "demo-builder" // HTML demo/visual builders need a headless browser check; hosted is Labs-only
	| "community-plugins" // per-user installs of arbitrary code: out of v1
	| "chatgpt-subscription" // sign-in waits on a server loopback redirect the browser cannot reach
	| "mcp-endpoint" // outside Claude clients cannot pass the gateway
	| "local-paths" // the server cannot see the learner's disk; attachments are uploads
	| "updater"; // the gateway rolls the image

export const HOSTED_FEATURE_MESSAGES: Record<HostedFeature, string> = {
	"code": "Running code is available in the desktop app. The web app does not run Python or C++ yet.",
	"accelerators": "Accelerators run notebook code, which is available in the desktop app only.",
	"hyperframes-video": "This video renderer is desktop-only. The web app makes notebook videos in your browser.",
	"demo-builder": "The web app draws visuals with Labs only.",
	"community-plugins": "Community plugins are available in the desktop app.",
	"chatgpt-subscription": "ChatGPT sign-in is available in the desktop app. Use an API key here.",
	"mcp-endpoint": "The Claude MCP endpoint is available in the desktop app.",
	"local-paths": "The web app cannot read files on your computer. Upload them instead.",
	"updater": "The web app updates itself.",
};

export function isHosted(env: Record<string, string | undefined>): boolean {
	return env.LH_HOSTED === "1";
}

/** Thrown by server entry points for features the hosted app does not offer. */
export class HostedRefusal extends Error {
	readonly feature: HostedFeature;
	constructor(feature: HostedFeature) {
		super(HOSTED_FEATURE_MESSAGES[feature]);
		this.name = "HostedRefusal";
		this.feature = feature;
	}
}

export function assertHostedAllows(feature: HostedFeature, env: Record<string, string | undefined>): void {
	if (isHosted(env)) throw new HostedRefusal(feature);
}

/** API routes refused outright when hosted (checked in proxy.ts before any
 * route work). Matched against the pathname. */
const REFUSED_API: ReadonlyArray<readonly [RegExp, HostedFeature]> = [
	[/^\/api\/accelerators(\/|$)/, "accelerators"],
	[/^\/api\/journals\/[^/]+\/cells\/[^/]+\/run\/?$/, "code"],
	[/^\/api\/journals\/[^/]+\/kernel\/?$/, "code"],
	[/^\/api\/journals\/[^/]+\/marimo\/?$/, "code"],
	[/^\/api\/journals\/[^/]+\/video\/?$/, "hyperframes-video"],
	[/^\/api\/settings\/notebook-video\/?$/, "hyperframes-video"],
	[/^\/api\/mcp\/?$/, "mcp-endpoint"],
	[/^\/api\/settings\/mcp(\/|$)/, "mcp-endpoint"],
];

export function hostedRefusedFeature(pathname: string, env: Record<string, string | undefined>): HostedFeature | undefined {
	if (!isHosted(env)) return;
	return REFUSED_API.find(([pattern]) => pattern.test(pathname))?.[1];
}
