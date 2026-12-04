import { test } from "node:test";
import assert from "node:assert/strict";
import { checkExpr, evalExpr, parseExpr } from "../src/expr.ts";
import { parseScene, TOOL_PARAMETERS } from "../src/scene.ts";
import { fitFrame, sampleFn, squareCorners, stageAt, toPx } from "../src/geometry.ts";
import { activate, describeScene } from "../src/backend.ts";

const pythagoras = {
	lab: "canvas",
	title: "Pythagorean theorem",
	view: { x: [-5, 9], y: [-5, 9] },
	steps: [
		{ say: "A right triangle with legs 3 and 4.", ops: [
			{ op: "point", id: "C", at: [0, 0], label: "C" },
			{ op: "point", id: "A", at: [4, 0], label: "A" },
			{ op: "point", id: "B", at: [0, 3], label: "B" },
			{ op: "polygon", id: "tri", points: ["A", "B", "C"] },
			{ op: "right_angle", at: "C", from: "A", to: "B", color: "red" },
		] },
		{ say: "Build a square on each side.", ops: [
			{ op: "square_on", id: "sa", from: "C", to: "A", side: "right", label: "$16$", color: "green" },
			{ op: "square_on", id: "sb", from: "B", to: "C", side: "right", label: "$9$", color: "yellow" },
			{ op: "square_on", id: "sc", from: "A", to: "B", side: "right", label: "$25$", color: "pink" },
		] },
		{ say: "The two small areas add up to the big one.", formula: "a^2+b^2=c^2", ops: [{ op: "highlight", target: "sc" }] },
	],
};

test("expressions: precedence, functions, safety", () => {
	assert.equal(evalExpr(parseExpr("-x^2 + 2*x"), { x: 3 }), -3);
	assert.equal(evalExpr(parseExpr("2^3^2"), {}), 512);
	assert.ok(Math.abs(evalExpr(parseExpr("sin(pi/2) + max(1, 2, 3)"), {}) - 4) < 1e-12);
	assert.throws(() => parseExpr("constructor.constructor('x')()"));
	assert.throws(() => parseExpr("alert(1)"), /unknown function/);
	assert.throws(() => parseExpr("1 +"), /end of expression/);
	assert.deepEqual(checkExpr("a*x", new Set(["x"])), { ok: false, reason: 'unknown variable(s) "a"' });
	assert.equal(evalExpr(parseExpr("toString"), {}), Number.NaN);
});

test("strict parse accepts a valid geometry scene", () => {
	const { errors, scene } = parseScene(pythagoras, "strict");
	assert.deepEqual(errors, []);
	assert.equal(scene.steps.length, 3);
	assert.equal(scene.view.grid, true);
	assert.match(describeScene(pythagoras), /3 step\(s\)/);
});

test("strict parse reports every problem with its location", () => {
	const { errors } = parseScene({
		lab: "canvas", title: "Bad", view: { x: [1, 1], y: [0, 2] },
		params: [{ name: "x", min: 0, max: 1, value: 0.5 }],
		steps: [{ say: "s", ops: [
			{ op: "segment", from: "P", to: [0, 0] },
			{ op: "fn", expr: "k*x" },
			{ op: "highlight", target: "nope" },
			{ op: "teleport" },
			{ op: "point", id: "A", at: [0, 0], color: "magenta" },
		] }],
	}, "strict");
	assert.ok(errors.some(e => e.startsWith("view.x")));
	assert.ok(errors.some(e => e.startsWith("params[0].name")));
	assert.ok(errors.some(e => e.includes('"P" is not an earlier point id')));
	assert.ok(errors.some(e => e.includes('unknown variable(s) "k"')));
	assert.ok(errors.some(e => e.includes('target "nope"')));
	assert.ok(errors.some(e => e.includes('unknown op "teleport"')));
	assert.ok(errors.some(e => e.includes("color must be one of")));
});

test("ids must be defined before use and never reused", () => {
	const { errors } = parseScene({ ...pythagoras, steps: [{ say: "x", ops: [
		{ op: "segment", from: "A", to: [1, 1] },
		{ op: "point", id: "A", at: [0, 0] },
		{ op: "point", id: "A", at: [1, 0] },
	] }] }, "strict");
	assert.equal(errors.length, 2);
	assert.match(errors[0]!, /"A" is not an earlier point id/);
	assert.match(errors[1]!, /id "A" is already used/);
});

test("lenient parse renders the complete prefix of a streaming scene", () => {
	const partial = { lab: "canvas", title: "Pyth", view: { x: [-5, 9], y: [-5, 9] }, steps: [
		pythagoras.steps[0],
		{ say: "Build a sq", ops: [{ op: "square_on", id: "sa", from: "C" }] },
	] };
	const { scene } = parseScene(partial, "lenient");
	assert.equal(scene.steps.length, 2);
	assert.equal(scene.steps[0]!.ops.length, 5);
	assert.equal(scene.steps[1]!.ops.length, 0, "the half-streamed op is skipped, not fatal");
	assert.doesNotThrow(() => parseScene(undefined, "lenient"));
	assert.doesNotThrow(() => parseScene({ steps: [null, { say: 3 }] }, "lenient"));
});

test("geometry: one scale on both axes, squares on the requested side", () => {
	const frame = fitFrame({ x: [0, 10], y: [0, 1], grid: true, axes: true });
	assert.equal(frame.height / frame.width, 0.5, "extreme aspect widens the short range");
	assert.equal(frame.scale, frame.width / (frame.x1 - frame.x0));
	assert.deepEqual(toPx(frame, [frame.x0, frame.y1]), [0, 0]);
	assert.deepEqual(squareCorners([0, 0], [4, 0], "right"), [[0, 0], [4, 0], [4, -4], [0, -4]]);
	assert.deepEqual(squareCorners([0, 0], [4, 0]), [[0, 0], [4, 0], [4, 4], [0, 4]]);
});

test("geometry: fn sampling breaks at asymptotes; stage folds steps", () => {
	const runs = sampleFn("1/x", -2, 2, {}, 4, 200);
	assert.equal(runs.length, 2);
	const { scene } = parseScene(pythagoras, "strict");
	assert.equal(stageAt(scene, 0).objects.length, 5);
	const last = stageAt(scene, 2);
	assert.equal(last.objects.length, 8);
	assert.deepEqual([...last.highlighted], ["sc"]);
	assert.equal(stageAt(scene, 1).highlighted.size, 0, "highlight is transient");
});

test("tool parameters are a valid native schema and backend registers teacher tool", async () => {
	const { validatePluginSchema } = await import("../../../src/core/plugin-validation.ts");
	assert.doesNotThrow(() => validatePluginSchema(TOOL_PARAMETERS));
	const registered: { instructions: unknown[]; tools: { agents: string[]; create: (c: unknown) => { name: string; execute: (...a: unknown[]) => Promise<{ content: { text: string }[] }> }[] }[] } = { instructions: [], tools: [] };
	const ctx = {
		signal: new AbortController().signal,
		handle: () => () => {},
		registerInstructions: (c: unknown) => { registered.instructions.push(c); return () => {}; },
		registerTools: (c: never) => { registered.tools.push(c); return () => {}; },
	};
	const dispose = activate(ctx as never);
	assert.equal(registered.tools[0]!.agents[0], "teacher");
	const [tool] = registered.tools[0]!.create({ chatId: "c", agent: "teacher" });
	assert.equal(tool!.name, "lab");
	const ok = await tool!.execute("call", pythagoras, undefined);
	assert.match(ok.content[0]!.text, /Rendered lab "Pythagorean theorem"/);
	await assert.rejects(() => tool!.execute("call", { ...pythagoras, view: {} }, undefined), /fix these and call lab again/);
	dispose();
});
