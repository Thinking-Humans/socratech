/**
 * Canvas lab DOM renderer: SVG stage (math coordinates, one scale) plus an
 * HTML overlay for TeX-capable labels. Redraws the whole stage per call —
 * scenes are small; `seen` keeps entrance animations to first appearance.
 */
import katex from "katex";
import { fitFrame, niceStep, resolvePos, sampleFn, squareCorners, stageAt, toPx, evalCoord, type Frame, type Vec } from "./geometry.ts";
import type { Color, Scene } from "./scene.ts";

const SVG = "http://www.w3.org/2000/svg";

/** Text with $...$ TeX segments → DOM nodes (KaTeX never throws, never trusts). */
export function richText(doc: Document, text: string): Node[] {
	const nodes: Node[] = [];
	text.split(/(\$[^$]+\$)/g).forEach(part => {
		if (!part) return;
		if (part.length > 2 && part.startsWith("$") && part.endsWith("$")) {
			const span = doc.createElement("span");
			span.innerHTML = katex.renderToString(part.slice(1, -1), { throwOnError: false, trust: false, output: "html" });
			nodes.push(span);
		} else nodes.push(doc.createTextNode(part));
	});
	return nodes;
}

export function texBlock(doc: Document, tex: string): HTMLElement {
	const div = doc.createElement("div");
	div.innerHTML = katex.renderToString(tex, { throwOnError: false, trust: false, displayMode: true, output: "html" });
	return div;
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
	const node = doc.createElementNS(SVG, name);
	for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
	return node;
}
const fmt = (n: number) => (Math.round(n * 100) / 100).toString();
const pts = (list: Vec[]) => list.map(p => `${fmt(p[0])},${fmt(p[1])}`).join(" ");
const finite = (p: Vec) => Number.isFinite(p[0]) && Number.isFinite(p[1]);

export interface DrawOptions { step: number; values: Record<string, number>; seen: Set<string> }

export function drawStage(doc: Document, stage: HTMLElement, scene: Scene, { step, values, seen }: DrawOptions): void {
	const frame = fitFrame(scene.view);
	const svg = el(doc, "svg", { viewBox: `0 0 ${frame.width} ${frame.height}`, class: "lab-svg", role: "img", "aria-label": scene.title });
	const overlay = doc.createElement("div");
	overlay.className = "lab-overlay";
	stage.replaceChildren(svg, overlay);
	stage.style.aspectRatio = `${frame.width} / ${frame.height}`;

	const defs = el(doc, "defs", {});
	for (const color of ["blue", "yellow", "green", "red", "pink", "teal", "orange", "purple", "grey"] satisfies Color[]) {
		const marker = el(doc, "marker", { id: `lab-arrow-${color}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
		marker.append(el(doc, "path", { d: "M0,0 L10,5 L0,10 z", class: `lab-fill c-${color}` }));
		defs.append(marker);
	}
	svg.append(defs);
	if (scene.view.grid || scene.view.axes) drawGrid(doc, svg, overlay, frame, scene.view);

	const state = stageAt(scene, step);
	const pos = (p: Parameters<typeof resolvePos>[0]) => toPx(frame, resolvePos(p, state.points, values));
	const label = (at: Vec, text: string, color: string, dx = 0, dy = 0) => {
		if (!finite(at)) return;
		const div = doc.createElement("div");
		div.className = `lab-label c-${color}`;
		const clamp = (v: number) => Math.min(96, Math.max(4, v));
		div.style.left = `${clamp(((at[0] + dx) / frame.width) * 100)}%`;
		div.style.top = `${clamp(((at[1] + dy) / frame.height) * 100)}%`;
		div.append(...richText(doc, text));
		overlay.append(div);
	};

	// Areas under strokes under points: a later square never hides a vertex.
	const layer = (name: string) => (name === "polygon" || name === "square_on" || name === "circle" ? 0 : name === "point" ? 2 : 1);
	const ordered = state.objects.map((o, i) => ({ o, i })).sort((a, b) => layer(a.o.op.op) - layer(b.o.op.op) || a.i - b.i).map(({ o }) => o);
	for (const { key, op } of ordered) {
		const color = ("color" in op && op.color) || "blue";
		const g = el(doc, "g", { class: `lab-obj c-${color}${state.highlighted.has(key) ? " lab-hl" : ""}${seen.has(key) ? "" : " lab-enter"}` });
		seen.add(key);
		const stroke = (extra: Record<string, string | number> = {}) => ({ class: "lab-stroke", ...extra });
		switch (op.op) {
			case "point": {
				const p = pos(op.at);
				if (!finite(p)) break;
				g.append(el(doc, "circle", { cx: fmt(p[0]), cy: fmt(p[1]), r: 4.5, class: "lab-fill" }));
				if (op.label) label(p, op.label, color, 8, -10);
				break;
			}
			case "segment": case "vector": {
				const a = op.op === "vector" && !op.from ? toPx(frame, [0, 0]) : pos(op.op === "vector" ? op.from! : op.from);
				const b = pos(op.to);
				if (!finite(a) || !finite(b)) break;
				g.append(el(doc, "line", stroke({
					x1: fmt(a[0]), y1: fmt(a[1]), x2: fmt(b[0]), y2: fmt(b[1]),
					...(op.op === "vector" ? { "marker-end": `url(#lab-arrow-${color})` } : {}),
					...(op.op === "segment" && op.dashed ? { "stroke-dasharray": "6 5" } : {}),
				})));
				if (op.label) {
					const mid: Vec = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
					label(mid, op.label, color, (-(b[1] - a[1]) / len) * 14, ((b[0] - a[0]) / len) * 14);
				}
				break;
			}
			case "line": {
				const a = pos(op.through[0]), b = pos(op.through[1]);
				if (!finite(a) || !finite(b)) break;
				const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
				if (!len) break;
				const k = (frame.width + frame.height) * 2 / len;
				g.append(el(doc, "line", stroke({ x1: fmt(a[0] - dx * k), y1: fmt(a[1] - dy * k), x2: fmt(b[0] + dx * k), y2: fmt(b[1] + dy * k), ...(op.dashed ? { "stroke-dasharray": "6 5" } : {}) })));
				if (op.label) label(b, op.label, color, 8, -12);
				break;
			}
			case "polygon": case "square_on": {
				let corners: Vec[];
				if (op.op === "square_on") {
					const a = resolvePos(op.from, state.points, values), b = resolvePos(op.to, state.points, values);
					corners = squareCorners(a, b, op.side).map(p => toPx(frame, p));
				} else corners = op.points.map(pos);
				if (!corners.every(finite)) break;
				g.append(el(doc, "polygon", { points: pts(corners), class: `lab-stroke ${op.op === "square_on" || op.fill ? "lab-area" : "lab-nofill"}` }));
				if (op.label) {
					const c: Vec = [corners.reduce((s, p) => s + p[0], 0) / corners.length, corners.reduce((s, p) => s + p[1], 0) / corners.length];
					label(c, op.label, color);
				}
				break;
			}
			case "circle": {
				const c = pos(op.center), r = evalCoord(op.radius, values) * frame.scale;
				if (!finite(c) || !(r > 0)) break;
				g.append(el(doc, "circle", { cx: fmt(c[0]), cy: fmt(c[1]), r: fmt(r), class: `lab-stroke ${op.fill ? "lab-area" : "lab-nofill"}` }));
				if (op.label) label([c[0], c[1] - r], op.label, color, 0, -12);
				break;
			}
			case "angle": case "right_angle": {
				const at = pos(op.at), f = pos(op.from), t = pos(op.to);
				if (![at, f, t].every(finite)) break;
				const u = unit(at, f), v = unit(at, t);
				if (!u || !v) break;
				if (op.op === "right_angle") {
					const s = 13;
					g.append(el(doc, "polyline", stroke({ points: pts([[at[0] + u[0] * s, at[1] + u[1] * s], [at[0] + (u[0] + v[0]) * s, at[1] + (u[1] + v[1]) * s], [at[0] + v[0] * s, at[1] + v[1] * s]]), class: "lab-stroke lab-nofill" })));
					break;
				}
				const r = 24, a1 = Math.atan2(u[1], u[0]);
				let delta = Math.atan2(v[1], v[0]) - a1;
				while (delta <= -Math.PI) delta += 2 * Math.PI;
				while (delta > Math.PI) delta -= 2 * Math.PI;
				const start: Vec = [at[0] + Math.cos(a1) * r, at[1] + Math.sin(a1) * r];
				const end: Vec = [at[0] + Math.cos(a1 + delta) * r, at[1] + Math.sin(a1 + delta) * r];
				g.append(el(doc, "path", { d: `M${fmt(start[0])},${fmt(start[1])} A${r},${r} 0 0 ${delta > 0 ? 1 : 0} ${fmt(end[0])},${fmt(end[1])}`, class: "lab-stroke lab-nofill" }));
				if (op.label) { const mid = a1 + delta / 2; label([at[0] + Math.cos(mid) * (r + 16), at[1] + Math.sin(mid) * (r + 16)], op.label, color); }
				break;
			}
			case "fn": {
				const lo = Math.max(frame.x0, op.domain?.[0] ?? -Infinity), hi = Math.min(frame.x1, op.domain?.[1] ?? Infinity);
				const runs = sampleFn(op.expr, lo, hi, values, frame.y1 - frame.y0);
				for (const run of runs) g.append(el(doc, "polyline", stroke({ points: pts(run.map(p => toPx(frame, p))), class: "lab-stroke lab-nofill", ...(op.dashed ? { "stroke-dasharray": "6 5" } : {}) })));
				const last = runs.at(-1)?.findLast(p => p[1] >= frame.y0 && p[1] <= frame.y1);
				if (op.label && last) label(toPx(frame, last), op.label, color, -8, -14);
				break;
			}
			case "label": {
				label(pos(op.at), op.text, color);
				break;
			}
		}
		svg.append(g);
	}
}

function unit(from: Vec, to: Vec): Vec | null {
	const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy);
	return len ? [dx / len, dy / len] : null;
}

function drawGrid(doc: Document, svg: SVGSVGElement, overlay: HTMLElement, f: Frame, view: Scene["view"]): void {
	const g = el(doc, "g", { class: "lab-grid" });
	const step = niceStep(Math.max(f.x1 - f.x0, f.y1 - f.y0));
	const tick = (value: number, x: number, y: number, anchor: string) => {
		if (Math.abs(value) < step / 1e6) return;
		const div = doc.createElement("div");
		div.className = `lab-tick lab-tick-${anchor}`;
		div.style.left = `${(x / f.width) * 100}%`;
		div.style.top = `${(y / f.height) * 100}%`;
		div.textContent = fmt(value);
		overlay.append(div);
	};
	const [ox, oy] = toPx(f, [0, 0]);
	const axisY = Math.min(Math.max(oy, 0), f.height), axisX = Math.min(Math.max(ox, 0), f.width);
	for (let x = Math.ceil(f.x0 / step) * step; x <= f.x1 + 1e-9; x += step) {
		const [px] = toPx(f, [x, 0]);
		if (view.grid) g.append(el(doc, "line", { x1: fmt(px), y1: 0, x2: fmt(px), y2: f.height, class: "lab-gridline" }));
		if (view.axes) tick(x, px, axisY, "x");
	}
	for (let y = Math.ceil(f.y0 / step) * step; y <= f.y1 + 1e-9; y += step) {
		const [, py] = toPx(f, [0, y]);
		if (view.grid) g.append(el(doc, "line", { x1: 0, y1: fmt(py), x2: f.width, y2: fmt(py), class: "lab-gridline" }));
		if (view.axes) tick(y, axisX, py, "y");
	}
	if (view.axes) {
		if (oy >= 0 && oy <= f.height) g.append(el(doc, "line", { x1: 0, y1: fmt(oy), x2: f.width, y2: fmt(oy), class: "lab-axis" }));
		if (ox >= 0 && ox <= f.width) g.append(el(doc, "line", { x1: fmt(ox), y1: 0, x2: fmt(ox), y2: f.height, class: "lab-axis" }));
	}
	svg.append(g);
}
