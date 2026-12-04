import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractJson, readReply, standalonePage, writeScene } from "../src/writer.ts";
import { activate } from "../src/backend.ts";
import { parseScene } from "../src/scene.ts";

const good = {
	lab: "canvas", title: "Line </script>", view: { x: [-5, 5], y: [-5, 5] },
	steps: [{ say: "A point.", ops: [{ op: "point", id: "A", at: [1, 1] }] }],
};
const bad = { ...good, steps: [{ say: "x", ops: [{ op: "segment", from: "P", to: [0, 0] }] }] };

const reply = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason, timestamp: 0 });
function fakeInference(replies: string[]) {
	const calls: { messages: unknown[] }[] = [];
	return {
		calls,
		inference: {
			complete: async (request: { context: { messages: unknown[] } }) => { calls.push({ messages: [...request.context.messages] }); return reply(replies.shift() ?? "") as never; },
		} as never,
	};
}
const model = { provider: "p", id: "m" };

test("replies: fenced JSON, declines and invalid scenes", () => {
	assert.deepEqual(extractJson("```json\n{\"a\":1}\n```"), { a: 1 });
	assert.equal(extractJson("no json"), undefined);
	assert.deepEqual(readReply(JSON.stringify({ none: "needs a 3D view" })), { none: "needs a 3D view" });
	assert.ok("scene" in readReply(JSON.stringify(good)));
	assert.match((readReply(JSON.stringify(bad)) as { errors: string[] }).errors[0]!, /not an earlier point id/);
});

test("writer repairs once with the validation errors, then gives up", async () => {
	const once = fakeInference([JSON.stringify(bad), JSON.stringify(good)]);
	const fixed = await writeScene(once.inference, model, "brief");
	assert.ok("scene" in fixed);
	assert.equal(once.calls.length, 2);
	assert.match(JSON.stringify(once.calls[1]!.messages.at(-1)), /Fix these problems/);
	const twice = fakeInference([JSON.stringify(bad), JSON.stringify(bad)]);
	assert.match((await writeScene(twice.inference, model, "brief") as { error: string }).error, /still invalid/);
	const declined = fakeInference([JSON.stringify({ none: "3D" })]);
	assert.deepEqual(await writeScene(declined.inference, model, "brief"), { none: "3D" });
});

test("standalone page escapes script breakouts", () => {
	const page = standalonePage(parseScene(good, "strict").scene, "console.log('</script>')", ".x{}");
	assert.equal(page.match(/<\/script>/gi)?.length, 2, "only the two real closing tags");
	assert.match(page, /<title>Line &#60;\/script&#62;<\/title>/);
	const json = /<script id="lab-scene" type="application\/json">(.*?)<\/script>/s.exec(page)![1]!;
	assert.equal(JSON.parse(json).title, "Line </script>");
});

test("visualize handler returns a page, or passes a decline through", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labs-"));
	fs.writeFileSync(path.join(dir, "standalone.js"), "/*renderer*/");
	fs.writeFileSync(path.join(dir, "styles.css"), ".lab{}");
	const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
	const { inference } = fakeInference([JSON.stringify(good), JSON.stringify({ none: "no fit" })]);
	const dispose = activate({
		directory: dir, signal: new AbortController().signal, inference,
		handle: (name: string, h: never) => { handlers.set(name, h); return () => {}; },
		registerInstructions: () => () => {}, registerTools: () => () => {},
	} as never);
	const visualize = handlers.get("visualize")!;
	const page = await visualize({ brief: "b", model }) as { html: string; steps: number };
	assert.equal(page.steps, 1);
	assert.match(page.html, /\/\*renderer\*\//);
	assert.deepEqual(await visualize({ brief: "b", model }), { none: "no fit" });
	await assert.rejects(async () => visualize({ brief: "" }), /needs a brief/);
	dispose();
	fs.rmSync(dir, { recursive: true });
});
