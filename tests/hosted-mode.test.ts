/**
 * Hosted web app (owner, 2026-12-04): only the gateway reaches a user's
 * container, proven by a per-machine secret header; desktop-only features
 * are refused on the server; uploads replace local paths; the app stops
 * itself when idle.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../proxy.ts";
import { apiRequestRefusal, GATEWAY_HEADER, gatewayAuthorized, hostedConfigProblems, subscriptionRequestOrigin } from "../src/server/desktop-access.ts";
import { hostedRefusedFeature, HostedRefusal, assertHostedAllows } from "../src/core/hosted.ts";
import { safeUploadPath, saveUpload, UploadError } from "../src/server/uploads.ts";
import { idleStopMinutes, nextIdleSince, startHostedIdleStop } from "../src/server/hosted-idle.ts";

const secret = "s".repeat(64);
const hosted = { LH_HOSTED: "1", LH_GATEWAY_SECRET: secret, LH_PUBLIC_ORIGIN: "https://app.thinkinghumans.world" };

function withEnv<T>(values: Record<string, string | undefined>, run: () => T): T {
	const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try { return run(); }
	finally {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

describe("hosted gateway gate", () => {
	it("needs the exact gateway secret", () => {
		assert.equal(gatewayAuthorized(new Headers({ [GATEWAY_HEADER]: secret }), hosted), true);
		assert.equal(gatewayAuthorized(new Headers({ [GATEWAY_HEADER]: `${secret}x` }), hosted), false);
		assert.equal(gatewayAuthorized(new Headers(), hosted), false);
		assert.equal(gatewayAuthorized(new Headers({ [GATEWAY_HEADER]: "short" }), { ...hosted, LH_GATEWAY_SECRET: "short" }), false, "short secrets never authorize");
	});

	it("refuses API calls without the secret, even same-origin localhost ones", () => {
		const req = new Request("http://127.0.0.1:3000/api/settings", { method: "POST", headers: { origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" } });
		assert.match(apiRequestRefusal(req, hosted) ?? "", /Sign in/);
	});

	it("accepts gateway requests whose browser Origin is the public https origin", () => {
		const req = new Request("http://10.0.0.2:3000/api/settings", { method: "POST", headers: { [GATEWAY_HEADER]: secret, origin: "https://app.thinkinghumans.world", host: "10.0.0.2:3000" } });
		assert.equal(apiRequestRefusal(req, hosted), undefined);
		assert.equal(subscriptionRequestOrigin(req, hosted), "https://app.thinkinghumans.world");
	});

	it("still refuses cross-site writes that come through the gateway", () => {
		const post = (headers: Record<string, string>) => new Request("http://10.0.0.2:3000/api/settings", { method: "POST", headers: { [GATEWAY_HEADER]: secret, ...headers } });
		assert.match(apiRequestRefusal(post({ "sec-fetch-site": "cross-site" }), hosted) ?? "", /Cross-site/);
		assert.match(apiRequestRefusal(post({ origin: "https://evil.example" }), hosted) ?? "", /Cross-site/);
		assert.match(apiRequestRefusal(post({ origin: "http://10.0.0.2:3000" }), hosted) ?? "", /Cross-site/, "the internal origin is not the public one");
		assert.equal(apiRequestRefusal(post({ origin: "https://app.thinkinghumans.world", "sec-fetch-site": "same-origin" }), hosted), undefined);
		assert.equal(apiRequestRefusal(new Request("http://10.0.0.2:3000/api/settings", { headers: { [GATEWAY_HEADER]: secret, "sec-fetch-site": "cross-site" } }), hosted), undefined, "reads are not writes");
	});

	it("refuses to boot with incomplete hosted config", () => {
		assert.deepEqual(hostedConfigProblems(hosted), []);
		assert.deepEqual(hostedConfigProblems({}), [], "not hosted, nothing to check");
		assert.equal(hostedConfigProblems({ ...hosted, LH_GATEWAY_SECRET: "short" }).length, 1);
		assert.equal(hostedConfigProblems({ ...hosted, LH_PUBLIC_ORIGIN: undefined }).length, 1);
		assert.equal(hostedConfigProblems({ ...hosted, LH_PUBLIC_ORIGIN: "ftp://x" }).length, 1);
		assert.equal(hostedConfigProblems({ ...hosted, LH_DESKTOP_API_SECRET: secret }).length, 1);
	});

	it("refuses desktop-only routes even through the gateway", () => {
		for (const route of ["/api/accelerators", "/api/accelerators/x", "/api/journals/j1/cells/c1/run", "/api/journals/j1/kernel", "/api/journals/j1/marimo", "/api/journals/j1/video", "/api/mcp", "/api/settings/mcp", "/api/settings/notebook-video"]) {
			const req = new Request(`http://10.0.0.2:3000${route}`, { headers: { [GATEWAY_HEADER]: secret } });
			assert.ok(apiRequestRefusal(req, hosted), route);
		}
		for (const route of ["/api/journals/j1/cells/c1/agent", "/api/journals/j1/video/youtube", "/api/settings", "/api/uploads"]) {
			assert.equal(hostedRefusedFeature(route, hosted), undefined, route);
		}
	});

	it("leaves desktop and browser modes untouched", () => {
		assert.equal(hostedRefusedFeature("/api/journals/j1/kernel", {}), undefined);
		assert.doesNotThrow(() => assertHostedAllows("code", {}));
		assert.throws(() => assertHostedAllows("code", hosted), HostedRefusal);
	});

	it("proxy refuses the MCP endpoint when hosted, bearer token or not", () => {
		withEnv({ ...hosted, LH_DESKTOP_SERVER: undefined, LH_DESKTOP_API_SECRET: undefined }, () => {
			assert.equal(proxy(new NextRequest("http://10.0.0.2:3000/api/mcp", { method: "POST", headers: { [GATEWAY_HEADER]: secret, authorization: "Bearer x" } })).status, 403);
			assert.equal(proxy(new NextRequest("http://10.0.0.2:3000/api/settings")).status, 403);
			assert.equal(proxy(new NextRequest("http://10.0.0.2:3000/api/settings", { headers: { [GATEWAY_HEADER]: secret } })).headers.get("x-middleware-next"), "1");
		});
	});
});

describe("attachment uploads", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-uploads-"));
	after(() => fs.rmSync(home, { recursive: true, force: true }));
	const body = (text: string) => new Blob([text]).stream();

	it("rejects unsafe names", () => {
		for (const bad of ["", "../x", "a/../b", "a/./b", "x\u0000y", "c:evil"]) assert.throws(() => safeUploadPath(bad), UploadError, bad);
		assert.equal(safeUploadPath("dir\\sub/file.txt"), "dir/sub/file.txt");
	});

	it("saves files under ~/uploads/<batch> and keeps folder trees", async () => {
		const one = await saveUpload({ relativePath: "notes.md", home }, body("hello"));
		assert.equal(fs.readFileSync(one.path, "utf8"), "hello");
		assert.ok(one.path.startsWith(path.join(home, "uploads") + path.sep));
		const a = await saveUpload({ relativePath: "proj/src/a.py", batch: "batch01", home }, body("a"));
		const b = await saveUpload({ relativePath: "proj/b.py", batch: "batch01", home }, body("b"));
		assert.equal(a.folder, b.folder);
		assert.equal(fs.readFileSync(path.join(a.folder, "proj", "src", "a.py"), "utf8"), "a");
		await assert.rejects(saveUpload({ relativePath: "proj/b.py", batch: "batch01", home }, body("again")), UploadError);
		await assert.rejects(saveUpload({ relativePath: "x", batch: "../../etc", home }, body("x")), UploadError);
	});
});

describe("hosted idle stop", () => {
	const probe = (windows: number, turns: number, background: number) => ({ windows: () => windows, turns: () => turns, background: () => background });

	it("is idle only with no windows, turns or background work", () => {
		assert.equal(nextIdleSince(probe(1, 0, 0), null, 10), null);
		assert.equal(nextIdleSince(probe(0, 1, 0), 5, 10), null, "a running turn resets idleness");
		assert.equal(nextIdleSince(probe(0, 0, 2), 5, 10), null);
		assert.equal(nextIdleSince(probe(0, 0, 0), null, 10), 10);
		assert.equal(nextIdleSince(probe(0, 0, 0), 5, 10), 5);
	});

	it("reads the timeout, defaulting to 15 minutes", () => {
		assert.equal(idleStopMinutes({}), 15);
		assert.equal(idleStopMinutes({ LH_IDLE_STOP_MINUTES: "3" }), 3);
		assert.equal(idleStopMinutes({ LH_IDLE_STOP_MINUTES: "nope" }), 15);
	});

	it("exits after the timeout and never outside hosted mode", async () => {
		let exits = 0;
		startHostedIdleStop({ env: {}, probe: probe(0, 0, 0), exit: () => exits++, tickMs: 5 });
		startHostedIdleStop({ env: { LH_HOSTED: "1", LH_IDLE_STOP_MINUTES: "0.0001" }, probe: probe(0, 0, 0), exit: () => exits++, tickMs: 5 });
		await new Promise((resolve) => setTimeout(resolve, 60));
		assert.equal(exits, 1);
	});
});
