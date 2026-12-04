/**
 * The lab scene contract, shared by backend (strict validation → error text
 * the teacher fixes in-turn) and frontend (lenient normalization of partial
 * streaming input → render what is complete so far).
 *
 * A scene is a short step list. Each step has a caption (`say`), optional
 * formula, and ops that ADD objects to the stage. Objects persist into later
 * steps; `highlight` is transient (only its own step); `remove` is permanent
 * from its step on. Coordinates are numbers or expressions over the scene's
 * slider params, so dragging a slider moves everything that depends on it.
 */
import { checkExpr, FUNCTION_NAMES } from "./expr.ts";

export const TOOL_NAME = "lab";
export const COLORS = ["blue", "yellow", "green", "red", "pink", "teal", "orange", "purple", "grey"] as const;
export type Color = (typeof COLORS)[number];

export type Coord = number | string;
/** Literal [x, y] (numbers or param expressions) or the id of an earlier point. */
export type Pos = [Coord, Coord] | string;

export interface Param { name: string; min: number; max: number; value: number; step?: number; label?: string }
interface Base { id?: string; color?: Color; label?: string }
export type Op =
	| (Base & { op: "point"; at: Pos })
	| (Base & { op: "segment"; from: Pos; to: Pos; dashed?: boolean })
	| (Base & { op: "line"; through: [Pos, Pos]; dashed?: boolean })
	| (Base & { op: "vector"; from?: Pos; to: Pos })
	| (Base & { op: "polygon"; points: Pos[]; fill?: boolean })
	| (Base & { op: "square_on"; from: Pos; to: Pos; side?: "left" | "right" })
	| (Base & { op: "circle"; center: Pos; radius: Coord; fill?: boolean })
	| (Base & { op: "angle"; at: Pos; from: Pos; to: Pos })
	| (Base & { op: "right_angle"; at: Pos; from: Pos; to: Pos })
	| (Base & { op: "fn"; expr: string; domain?: [number, number]; dashed?: boolean })
	| (Base & { op: "label"; at: Pos; text: string })
	| { op: "highlight"; target: string }
	| { op: "remove"; target: string };
export type OpName = Op["op"];
export interface Step { say: string; formula?: string; ops: Op[] }
export interface Scene {
	lab: "canvas";
	title: string;
	view: { x: [number, number]; y: [number, number]; grid: boolean; axes: boolean };
	params: Param[];
	steps: Step[];
}

export const LIMITS = { title: 80, say: 400, formula: 200, label: 80, text: 120, steps: 24, opsPerStep: 40, ops: 200, params: 6, polygon: 24 } as const;
const ID = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const RESERVED = new Set(["x", "pi", "e", "tau", ...FUNCTION_NAMES]);

// ── JSON Schema for the tool parameters (what the model sees) ──────────────

const coord = { anyOf: [{ type: "number" }, { type: "string", description: "Expression over slider params, e.g. \"3*cos(t)\"" }] };
const pos = {
	anyOf: [
		{ type: "array", items: coord, minItems: 2, maxItems: 2, description: "[x, y] in math coordinates" },
		{ type: "string", description: "id of an earlier point" },
	],
};
const base = {
	id: { type: "string", description: "Name it to reference later (points as positions; anything as highlight/remove target)." },
	color: { type: "string", enum: [...COLORS] },
	label: { type: "string", description: "Short text; $...$ is TeX." },
};
/** Op name → [required fields, what it draws]. Drives the schema docs. */
const OPS: Record<OpName, [string, string]> = {
	point: ["at", "dot"],
	segment: ["from, to", "line segment (dashed optional)"],
	line: ["through: [pos, pos]", "infinite line"],
	vector: ["to (from defaults to origin)", "arrow"],
	polygon: ["points (≥ 3)", "closed polygon (fill optional)"],
	square_on: ["from, to", "square built on segment from→to; side left|right of from→to (default left); label shows in its center"],
	circle: ["center, radius", "circle (fill optional)"],
	angle: ["at, from, to", "arc marking the angle at `at` between rays to `from` and `to`"],
	right_angle: ["at, from, to", "right-angle mark at `at`"],
	fn: ["expr", "graph y = expr(x); expr may use x and slider params; domain optional"],
	label: ["at, text", "text at a position"],
	highlight: ["target", "emphasize an earlier object during THIS step only"],
	remove: ["target", "remove an earlier object from this step on"],
};
/* One flat object schema, not an anyOf per op: host argument validation
 * reports anyOf mismatches opaquely, which the teacher cannot act on. The
 * flat shape lets every structural mistake reach parseScene's precise list. */
const OP_SCHEMA = {
	type: "object",
	description: `One drawing op. Fields by op — ${Object.entries(OPS).map(([op, [req, what]]) => `${op} (${req}): ${what}`).join("; ")}.`,
	properties: {
		op: { type: "string", enum: Object.keys(OPS) },
		...base,
		at: pos, from: pos, to: pos, center: pos,
		through: { type: "array", items: pos, minItems: 2, maxItems: 2 },
		points: { type: "array", items: pos },
		radius: coord,
		expr: { type: "string", description: "fn only: y as an expression of x and slider params, e.g. \"a*sin(k*x)\"" },
		domain: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
		text: { type: "string", description: "label only; $...$ is TeX" },
		target: { type: "string", description: "highlight/remove: an earlier op's id" },
		side: { type: "string", enum: ["left", "right"] },
		dashed: { type: "boolean" },
		fill: { type: "boolean" },
	},
	required: ["op"],
};

export const TOOL_PARAMETERS = {
	type: "object",
	properties: {
		lab: { type: "string", enum: ["canvas"], description: "Which lab engine. canvas = 2D math stage (graphs + geometry + vectors)." },
		title: { type: "string", description: "Short card title." },
		view: {
			type: "object",
			description: "Visible math-coordinate window. Keep proportions sensible; the stage keeps 1:1 aspect when ranges are equal.",
			properties: {
				x: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
				y: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
				grid: { type: "boolean", description: "Default true." },
				axes: { type: "boolean", description: "Default true." },
			},
			required: ["x", "y"],
		},
		params: {
			type: "array",
			description: "Sliders the learner can drag. Use their names inside coordinate/fn expressions.",
			items: {
				type: "object",
				properties: {
					name: { type: "string" }, min: { type: "number" }, max: { type: "number" }, value: { type: "number" },
					step: { type: "number" }, label: { type: "string" },
				},
				required: ["name", "min", "max", "value"],
			},
		},
		steps: {
			type: "array",
			minItems: 1,
			description: "The lesson, one idea per step. Objects persist across steps.",
			items: {
				type: "object",
				properties: {
					say: { type: "string", description: "One-line caption for this step (≤ 25 words); $...$ is TeX." },
					formula: { type: "string", description: "Optional TeX formula shown under the caption." },
					ops: { type: "array", items: OP_SCHEMA },
				},
				required: ["say"],
			},
		},
	},
	required: ["lab", "title", "view", "steps"],
};

// ── Validation ─────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const range = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]) && v[0] < v[1];

interface Env { params: Set<string>; points: Set<string>; ids: Set<string> }

/** Validate one op against the environment; returns the normalized op or an error reason. */
function checkOp(raw: unknown, env: Env): { op: Op } | { error: string } {
	if (!isObj(raw) || typeof raw.op !== "string") return { error: "each op needs an \"op\" name" };
	const name = raw.op;
	const coordOk = (v: unknown, what: string): string | null => {
		if (finite(v)) return null;
		if (typeof v !== "string") return `${what} must be a number or expression`;
		const result = checkExpr(v, env.params);
		return result.ok ? null : `${what} "${v}": ${result.reason}`;
	};
	const posOk = (v: unknown, what: string): string | null => {
		if (typeof v === "string") return env.points.has(v) ? null : `${what} "${v}" is not an earlier point id`;
		if (!Array.isArray(v) || v.length !== 2) return `${what} must be [x, y] or a point id`;
		return coordOk(v[0], `${what}[0]`) ?? coordOk(v[1], `${what}[1]`);
	};
	const color = raw.color;
	if (color !== undefined && !(COLORS as readonly unknown[]).includes(color)) return { error: `color must be one of ${COLORS.join(", ")}` };
	if (raw.label !== undefined && !str(raw.label, LIMITS.label)) return { error: `label must be 1–${LIMITS.label} characters` };
	const id = raw.id;
	if (id !== undefined) {
		if (typeof id !== "string" || !ID.test(id)) return { error: `id "${String(id)}" must be a short identifier` };
		if (env.ids.has(id) || env.params.has(id)) return { error: `id "${id}" is already used` };
	}
	let error: string | null = null;
	switch (name) {
		case "point": error = posOk(raw.at, "at"); break;
		case "segment": case "square_on": error = posOk(raw.from, "from") ?? posOk(raw.to, "to");
			if (!error && name === "square_on" && raw.side !== undefined && raw.side !== "left" && raw.side !== "right") error = "side must be left or right";
			break;
		case "line": error = Array.isArray(raw.through) && raw.through.length === 2 ? posOk(raw.through[0], "through[0]") ?? posOk(raw.through[1], "through[1]") : "through must be two positions"; break;
		case "vector": error = (raw.from === undefined ? null : posOk(raw.from, "from")) ?? posOk(raw.to, "to"); break;
		case "polygon":
			if (!Array.isArray(raw.points) || raw.points.length < 3 || raw.points.length > LIMITS.polygon) error = `points must list 3–${LIMITS.polygon} positions`;
			else for (const [i, p] of raw.points.entries()) { error = posOk(p, `points[${i}]`); if (error) break; }
			break;
		case "circle": error = posOk(raw.center, "center") ?? coordOk(raw.radius, "radius"); break;
		case "angle": case "right_angle": error = posOk(raw.at, "at") ?? posOk(raw.from, "from") ?? posOk(raw.to, "to"); break;
		case "fn": {
			if (typeof raw.expr !== "string") { error = "expr must be a string"; break; }
			const result = checkExpr(raw.expr, new Set([...env.params, "x"]));
			if (!result.ok) error = `expr "${raw.expr}": ${result.reason}`;
			else if (raw.domain !== undefined && !range(raw.domain)) error = "domain must be [min, max] with min < max";
			break;
		}
		case "label": error = posOk(raw.at, "at") ?? (str(raw.text, LIMITS.text) ? null : `text must be 1–${LIMITS.text} characters`); break;
		case "highlight": case "remove":
			error = typeof raw.target === "string" && env.ids.has(raw.target) ? null : `target "${String(raw.target)}" is not an earlier id`;
			break;
		default: return { error: `unknown op "${name}" (use ${Object.keys(OPS).join(", ")})` };
	}
	if (error) return { error: `${name}: ${error}` };
	if (typeof id === "string") { env.ids.add(id); if (name === "point") env.points.add(id); }
	return { op: raw as unknown as Op };
}

function checkParams(raw: unknown, errors: string[]): Param[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) { errors.push("params must be an array"); return []; }
	if (raw.length > LIMITS.params) errors.push(`at most ${LIMITS.params} params`);
	const out: Param[] = [];
	for (const [i, p] of raw.slice(0, LIMITS.params).entries()) {
		if (!isObj(p) || typeof p.name !== "string" || !ID.test(p.name) || RESERVED.has(p.name)) { errors.push(`params[${i}].name must be an identifier other than x, pi, e, tau or a function name`); continue; }
		if (out.some(q => q.name === p.name)) { errors.push(`params[${i}].name "${p.name}" is duplicated`); continue; }
		if (!finite(p.min) || !finite(p.max) || !finite(p.value) || p.min >= p.max || p.value < p.min || p.value > p.max) { errors.push(`params[${i}] needs min < max and min ≤ value ≤ max`); continue; }
		if (p.step !== undefined && !(finite(p.step) && p.step > 0)) { errors.push(`params[${i}].step must be positive`); continue; }
		if (p.label !== undefined && !str(p.label, LIMITS.label)) { errors.push(`params[${i}].label too long`); continue; }
		out.push({ name: p.name, min: p.min, max: p.max, value: p.value, ...(p.step !== undefined ? { step: p.step as number } : {}), ...(p.label !== undefined ? { label: p.label as string } : {}) });
	}
	return out;
}

/**
 * Strict: any problem → { errors } listing every issue (the teacher fixes and
 * re-calls). Lenient (streaming): skip what is invalid or incomplete and
 * return whatever renders; never throws.
 */
export function parseScene(input: unknown, mode: "strict" | "lenient"): { scene: Scene; errors: string[] } {
	const errors: string[] = [];
	const raw = isObj(input) ? input : {};
	if (raw.lab !== "canvas") errors.push(`lab must be "canvas"`);
	const title = typeof raw.title === "string" ? raw.title.slice(0, LIMITS.title) : "";
	if (!str(raw.title, LIMITS.title)) errors.push(`title must be 1–${LIMITS.title} characters`);
	const view = isObj(raw.view) ? raw.view : {};
	const x = range(view.x) ? view.x : (errors.push("view.x must be [min, max] with min < max"), [-10, 10] as [number, number]);
	const y = range(view.y) ? view.y : (errors.push("view.y must be [min, max] with min < max"), [-10, 10] as [number, number]);
	const params = checkParams(raw.params, errors);
	const env: Env = { params: new Set(params.map(p => p.name)), points: new Set(), ids: new Set() };
	const steps: Step[] = [];
	const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
	if (!rawSteps.length) errors.push("steps must have at least one step");
	if (rawSteps.length > LIMITS.steps) errors.push(`at most ${LIMITS.steps} steps`);
	let total = 0;
	for (const [i, s] of rawSteps.slice(0, LIMITS.steps).entries()) {
		if (!isObj(s)) { errors.push(`steps[${i}] must be an object`); continue; }
		const say = typeof s.say === "string" ? s.say.slice(0, LIMITS.say) : "";
		if (!str(s.say, LIMITS.say)) errors.push(`steps[${i}].say must be 1–${LIMITS.say} characters`);
		if (s.formula !== undefined && !str(s.formula, LIMITS.formula)) errors.push(`steps[${i}].formula must be 1–${LIMITS.formula} characters`);
		const ops: Op[] = [];
		const rawOps = s.ops === undefined ? [] : Array.isArray(s.ops) ? s.ops : (errors.push(`steps[${i}].ops must be an array`), []);
		if (rawOps.length > LIMITS.opsPerStep) errors.push(`steps[${i}] has more than ${LIMITS.opsPerStep} ops`);
		for (const [j, o] of rawOps.slice(0, LIMITS.opsPerStep).entries()) {
			if (total >= LIMITS.ops) { errors.push(`more than ${LIMITS.ops} ops in total`); break; }
			const result = checkOp(o, env);
			if ("error" in result) errors.push(`steps[${i}].ops[${j}] ${result.error}`);
			else { ops.push(result.op); total++; }
		}
		if (mode === "lenient" && !say && !ops.length) continue;
		steps.push({ say, ...(str(s.formula, LIMITS.formula) ? { formula: s.formula } : {}), ops });
	}
	const scene: Scene = {
		lab: "canvas", title, params, steps,
		view: { x, y, grid: view.grid !== false, axes: view.axes !== false },
	};
	return { scene, errors };
}

// ── Teacher-facing catalog + instructions ──────────────────────────────────

/** One line per lab: id — use when — not for. Grows as engines land. */
export const CATALOG = [
	"canvas — 2D math stage: function graphs with sliders, coordinate geometry (points, segments, polygons, circles, angles, right-angle marks, squares on sides), vectors, labels. Use for: algebra/calculus graphs, transformations, trig on the unit circle, Pythagoras/similarity/constructions, vector addition. Not for: flows/hierarchies (use mermaid), algorithms on data structures, physics over time.",
];

export const INSTRUCTIONS = `## Labs — prebuilt visual instruments (instant, no build wait)

The \`${TOOL_NAME}\` tool renders a prebuilt, tested visual lab directly in the lesson from a short scene script. It appears immediately and plays step by step with your captions — no background job, no wait. When a lab fits the idea, prefer it over the \`demo\` and \`visual\` builders; use those only for what no lab covers.

Available labs:
${CATALOG.map(line => `- ${line}`).join("\n")}

Writing a scene:
- 3–8 steps, one idea each, concrete case first. Each step's \`say\` is one short caption the learner reads while the picture changes; put the main formula in \`formula\`.
- Objects persist across steps; add new ones per step, \`highlight\` an object to point at it for one step, \`remove\` to clear it.
- Give points ids and reuse them as positions ("A", "B", "C"), so geometry stays consistent.
- Add params (sliders) when dragging builds intuition, and use their names in coordinates and fn expressions.
- Pick \`view\` so everything fits with a little margin.
- If the tool returns validation errors, fix exactly those and call it again.
- After it renders, teach with it: refer to steps, colors and sliders by name.`;
