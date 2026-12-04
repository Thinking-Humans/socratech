import { test } from "node:test";
import assert from "node:assert/strict";
import { activate } from "../src/main.ts";

// linkedom's bundled .d.ts conflicts with lib.dom under skipLibCheck:false;
// a non-literal specifier keeps its types out of the program.
const linkedom = "linkedom";
const { parseHTML } = (await import(linkedom)) as { parseHTML: (html: string) => { document: Document; window: { HTMLInputElement: unknown } } };

const scene = {
	lab: "canvas", title: "Sine", view: { x: [-7, 7], y: [-3, 3] },
	params: [{ name: "a", min: 0, max: 2, value: 1, label: "amplitude $a$" }],
	steps: [
		{ say: "Start with $y=\\sin x$.", ops: [{ op: "fn", id: "f", expr: "sin(x)", color: "blue" }] },
		{ say: "Scale it by $a$.", formula: "y=a\\sin x", ops: [{ op: "fn", id: "g", expr: "a*sin(x)", color: "yellow" }] },
	],
};

function setup() {
	const { document, window } = parseHTML("<html><body><div id=c></div></body></html>");
	Object.assign(globalThis, { HTMLInputElement: window.HTMLInputElement });
	let renderer: { mount: (c: HTMLElement, t: unknown) => (() => void) | void } | undefined;
	const dispose = activate({ registerToolRenderer: (r: never) => { renderer = r; return () => {}; } } as never);
	const container = document.getElementById("c") as unknown as HTMLElement;
	return { document, container, renderer: renderer!, dispose };
}
const props = (input: unknown, state: string) => ({ toolName: "lab", toolCallId: "t1", input, state, signal: new AbortController().signal });

test("renders a finished scene paused on step 1 with sliders", () => {
	const { container, renderer, dispose } = setup();
	const cleanup = renderer.mount(container, props(scene, "output-available"));
	assert.equal(container.querySelector(".lab-title")!.textContent, "Sine");
	assert.equal(container.querySelector(".lab-counter")!.textContent, "1 / 2");
	assert.equal(container.querySelectorAll(".lab-obj").length, 1);
	assert.equal(container.querySelector(".lab-btn[aria-label=Play]")!.textContent, "Play", "history loads paused");
	assert.equal(container.querySelectorAll(".lab-slider input").length, 1);
	assert.ok(container.querySelector(".lab-caption .katex"), "caption TeX rendered");
	(container.querySelector(".lab-btn[aria-label='Next step']") as HTMLButtonElement).dispatchEvent(new (container.ownerDocument.defaultView as unknown as typeof globalThis).Event("click"));
	assert.equal(container.querySelector(".lab-counter")!.textContent, "2 / 2");
	assert.equal(container.querySelectorAll(".lab-obj").length, 2);
	assert.ok(container.querySelector(".lab-formula .katex-display"));
	if (typeof cleanup === "function") cleanup();
	dispose();
});

test("streaming remounts reuse one instance and hold back the partial step", () => {
	const { container, renderer, dispose } = setup();
	const partial = { ...scene, steps: [scene.steps[0], { say: "Scale" }] };
	const first = renderer.mount(container, props(partial, "input-streaming"));
	const root = container.querySelector(".lab");
	assert.equal(container.querySelector(".lab-counter")!.textContent, "1 / 2…");
	assert.equal((container.querySelector(".lab-btn[aria-label='Next step']") as HTMLButtonElement).disabled, true, "partial step not reachable");
	assert.equal(container.querySelector(".lab-btn[aria-label=Play]")!.textContent, "Pause", "live call autoplays");
	if (typeof first === "function") first();
	renderer.mount(container, props(scene, "input-available"));
	assert.equal(container.querySelector(".lab"), root, "same instance reattached");
	assert.equal((container.querySelector(".lab-btn[aria-label='Next step']") as HTMLButtonElement).disabled, false);
	dispose();
});

test("an invalid call collapses to a short note", () => {
	const { container, renderer, dispose } = setup();
	renderer.mount(container, { ...props({}, "output-error"), toolCallId: "t2" });
	assert.match(container.querySelector(".lab-title")!.textContent!, /teacher is fixing it/);
	assert.equal(container.querySelector(".lab-stage")!.childNodes.length, 0);
	dispose();
});
