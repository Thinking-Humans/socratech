/**
 * Pure geometry for the canvas lab: view fitting, position resolution,
 * function sampling. No DOM — unit-tested directly.
 */
import { evalExpr, parseExpr, type Expr } from "./expr.ts";
import type { Coord, Op, Pos, Scene } from "./scene.ts";

export type Vec = [number, number];
export const STAGE_WIDTH = 600;
const MIN_RATIO = 0.5, MAX_RATIO = 1.1;

export interface Frame { x0: number; x1: number; y0: number; y1: number; scale: number; width: number; height: number }

/** Fit the view to the stage with ONE scale for both axes (circles stay
 * round, squares square). An extreme aspect widens the short range. */
export function fitFrame(view: Scene["view"]): Frame {
	let [x0, x1] = view.x, [y0, y1] = view.y;
	const ratio = (y1 - y0) / (x1 - x0);
	if (ratio > MAX_RATIO) { const half = (y1 - y0) / MAX_RATIO / 2, c = (x0 + x1) / 2; x0 = c - half; x1 = c + half; }
	if (ratio < MIN_RATIO) { const half = (x1 - x0) * MIN_RATIO / 2, c = (y0 + y1) / 2; y0 = c - half; y1 = c + half; }
	const scale = STAGE_WIDTH / (x1 - x0);
	return { x0, x1, y0, y1, scale, width: STAGE_WIDTH, height: Math.round((y1 - y0) * scale) };
}

export const toPx = (f: Frame, [x, y]: Vec): Vec => [(x - f.x0) * f.scale, (f.y1 - y) * f.scale];

/** 1, 2 or 5 × 10^k so roughly `target` grid lines span the range. */
export function niceStep(span: number, target = 10): number {
	const raw = span / target, mag = 10 ** Math.floor(Math.log10(raw)), n = raw / mag;
	return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

const exprCache = new Map<string, Expr | null>();
function compiled(source: string): Expr | null {
	let expr = exprCache.get(source);
	if (expr === undefined) {
		try { expr = parseExpr(source); } catch { expr = null; }
		if (exprCache.size > 2000) exprCache.clear();
		exprCache.set(source, expr);
	}
	return expr;
}

export function evalCoord(c: Coord, scope: Readonly<Record<string, number>>): number {
	if (typeof c === "number") return c;
	const expr = compiled(c);
	return expr ? evalExpr(expr, scope) : Number.NaN;
}

/** Resolve a position: literal [x, y] or a point id (looked up in `points`). */
export function resolvePos(p: Pos, points: ReadonlyMap<string, Pos>, scope: Readonly<Record<string, number>>, depth = 0): Vec {
	if (typeof p === "string") {
		const target = points.get(p);
		return target === undefined || depth > 16 ? [Number.NaN, Number.NaN] : resolvePos(target, points, scope, depth + 1);
	}
	return [evalCoord(p[0], scope), evalCoord(p[1], scope)];
}

/** Square on from→to: the four corners, on the left of the direction by default. */
export function squareCorners(a: Vec, b: Vec, side: "left" | "right" = "left"): [Vec, Vec, Vec, Vec] {
	const dx = b[0] - a[0], dy = b[1] - a[1];
	const n: Vec = side === "left" ? [-dy, dx] : [dy, -dx];
	return [a, b, [b[0] + n[0], b[1] + n[1]], [a[0] + n[0], a[1] + n[1]]];
}

/** Sample y = expr(x) across [lo, hi]; break into runs at non-finite values or jumps (asymptotes). */
export function sampleFn(source: string, lo: number, hi: number, scope: Readonly<Record<string, number>>, ySpan: number, samples = 240): Vec[][] {
	const expr = compiled(source);
	if (!expr || !(hi > lo)) return [];
	const runs: Vec[][] = [];
	let run: Vec[] = [], prev: number | undefined;
	for (let i = 0; i <= samples; i++) {
		const x = lo + (hi - lo) * i / samples;
		const y = evalExpr(expr, { ...scope, x });
		const jump = prev !== undefined && Math.abs(y - prev) > ySpan * 4;
		if (!Number.isFinite(y) || jump) {
			if (run.length > 1) runs.push(run);
			run = Number.isFinite(y) ? [[x, y]] : [];
		} else run.push([x, y]);
		prev = Number.isFinite(y) ? y : undefined;
	}
	if (run.length > 1) runs.push(run);
	return runs;
}

/** Stable key for an op occurrence: its id, else step/index. */
export const opKey = (op: Op, step: number, index: number): string => ("id" in op && op.id) || `s${step}o${index}`;

export interface StageState {
	/** Visible drawable ops in insertion order, keyed. */
	objects: { key: string; op: Exclude<Op, { op: "highlight" | "remove" }>; step: number }[];
	/** Every point id defined so far (removed points still anchor positions). */
	points: Map<string, Pos>;
	highlighted: Set<string>;
}

/** Fold steps 0..upto into what the stage shows at step `upto`. */
export function stageAt(scene: Scene, upto: number): StageState {
	const objects: StageState["objects"] = [];
	const points = new Map<string, Pos>();
	const highlighted = new Set<string>();
	scene.steps.slice(0, upto + 1).forEach((step, s) => step.ops.forEach((op, i) => {
		if (op.op === "remove") { const at = objects.findIndex(o => o.key === op.target); if (at >= 0) objects.splice(at, 1); return; }
		if (op.op === "highlight") { if (s === upto) highlighted.add(op.target); return; }
		if (op.op === "point" && op.id) points.set(op.id, op.at);
		objects.push({ key: opKey(op, s, i), op, step: s });
	}));
	return { objects, points, highlighted };
}
