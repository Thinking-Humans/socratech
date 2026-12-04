/**
 * Hosted attachments (owner, 2026-12-04): the browser uploads files and
 * gets back the saved paths; plain browser mode never uploads.
 */
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { canUploadAttachments, uploadAttachmentFiles, uploadAttachmentFolder } from "../components/hosted.ts";

const saved = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
afterEach(() => Object.assign(globalThis, saved));

function setup(hosted: boolean, desktop = false) {
	Object.assign(globalThis, {
		window: desktop ? { lh: { getPathForFile: () => "/x" } } : {},
		document: { documentElement: { dataset: hosted ? { lhHosted: "1" } : {} } },
	});
}

it("uploads only in hosted mode without the desktop bridge", () => {
	setup(true); assert.equal(canUploadAttachments(), true);
	setup(false); assert.equal(canUploadAttachments(), false, "plain browser mode keeps the desktop-only notice");
	setup(true, true); assert.equal(canUploadAttachments(), false);
});

it("uploads files one by one and reports failures without dropping the rest", async () => {
	setup(true);
	const seen: Array<{ name: string; batch?: string }> = [];
	globalThis.fetch = (async (_url: string, init: RequestInit) => {
		const headers = init.headers as Record<string, string>;
		const name = decodeURIComponent(headers["x-file-name"] ?? "");
		seen.push({ name, batch: headers["x-upload-batch"] });
		if (name === "bad.bin") return new Response(JSON.stringify({ error: "too big" }), { status: 400 });
		return new Response(JSON.stringify({ path: `/home/u/uploads/b/${name}`, folder: "/home/u/uploads/b" }));
	}) as typeof fetch;
	const result = await uploadAttachmentFiles([new File(["a"], "a.pdf"), new File(["b"], "bad.bin"), new File(["c"], "c d.txt")]);
	assert.deepEqual(result.paths, ["/home/u/uploads/b/a.pdf", "/home/u/uploads/b/c d.txt"]);
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0]!, /bad\.bin: too big/);
	assert.ok(seen.every((s) => s.batch === undefined), "separate files get separate batches");
});

it("uploads a folder as one batch and returns the folder path", async () => {
	setup(true);
	const batches = new Set<string>();
	globalThis.fetch = (async (_url: string, init: RequestInit) => {
		const headers = init.headers as Record<string, string>;
		batches.add(headers["x-upload-batch"] ?? "");
		return new Response(JSON.stringify({ path: "/p", folder: "/home/u/uploads/f00d" }));
	}) as typeof fetch;
	const file = (name: string, rel: string) => Object.defineProperty(new File(["x"], name), "webkitRelativePath", { value: rel });
	const result = await uploadAttachmentFolder([file("a.py", "proj/a.py"), file("b.py", "proj/src/b.py")]);
	assert.equal(batches.size, 1);
	assert.equal(result.path, "/home/u/uploads/f00d/proj/");
	assert.deepEqual(result.errors, []);
});
