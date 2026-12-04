/**
 * Safe math expressions for lab scenes: a tiny Pratt parser, never eval.
 * Shared by the backend (validation) and the frontend (evaluation), so a
 * scene the tool accepted is a scene the renderer can draw.
 *
 * Grammar: numbers, identifiers (variables, constants pi/e), + - * / ^,
 * unary +/-, parentheses, and calls to the FUNCTIONS whitelist. `^` is
 * right-associative and binds tighter than unary minus (-x^2 = -(x^2)).
 */

export type Expr =
	| { k: "num"; v: number }
	| { k: "var"; name: string }
	| { k: "neg"; a: Expr }
	| { k: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: Expr; b: Expr }
	| { k: "call"; fn: string; args: Expr[] };

const FUNCTIONS: Record<string, { arity: [number, number]; f: (...args: number[]) => number }> = {
	sin: { arity: [1, 1], f: Math.sin },
	cos: { arity: [1, 1], f: Math.cos },
	tan: { arity: [1, 1], f: Math.tan },
	asin: { arity: [1, 1], f: Math.asin },
	acos: { arity: [1, 1], f: Math.acos },
	atan: { arity: [1, 1], f: Math.atan },
	atan2: { arity: [2, 2], f: Math.atan2 },
	sinh: { arity: [1, 1], f: Math.sinh },
	cosh: { arity: [1, 1], f: Math.cosh },
	tanh: { arity: [1, 1], f: Math.tanh },
	sqrt: { arity: [1, 1], f: Math.sqrt },
	abs: { arity: [1, 1], f: Math.abs },
	exp: { arity: [1, 1], f: Math.exp },
	ln: { arity: [1, 1], f: Math.log },
	log: { arity: [1, 1], f: Math.log10 },
	floor: { arity: [1, 1], f: Math.floor },
	ceil: { arity: [1, 1], f: Math.ceil },
	round: { arity: [1, 1], f: Math.round },
	sign: { arity: [1, 1], f: Math.sign },
	min: { arity: [2, 8], f: Math.min },
	max: { arity: [2, 8], f: Math.max },
};
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

export const FUNCTION_NAMES = Object.keys(FUNCTIONS);
export const MAX_EXPR_LENGTH = 300;

type Token = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };

function tokenize(source: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	while (i < source.length) {
		const c = source[i]!;
		if (/\s/.test(c)) { i++; continue; }
		const num = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(source.slice(i));
		if (num) { tokens.push({ t: "num", v: Number(num[0]) }); i += num[0].length; continue; }
		const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
		if (id) { tokens.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
		if ("+-*/^(),".includes(c)) { tokens.push({ t: "op", v: c }); i++; continue; }
		throw new Error(`unexpected character "${c}"`);
	}
	return tokens;
}

/** Parse an expression; throws Error with a short reason on bad input. */
export function parseExpr(source: string): Expr {
	if (source.length > MAX_EXPR_LENGTH) throw new Error(`expression longer than ${MAX_EXPR_LENGTH} characters`);
	const tokens = tokenize(source);
	let pos = 0;
	const peek = () => tokens[pos];
	const isOp = (v: string) => { const t = peek(); return t?.t === "op" && t.v === v; };
	const expectOp = (v: string) => { if (!isOp(v)) throw new Error(`expected "${v}"`); pos++; };

	function primary(): Expr {
		const t = peek();
		if (!t) throw new Error("unexpected end of expression");
		pos++;
		if (t.t === "num") return { k: "num", v: t.v };
		if (t.t === "id") {
			if (isOp("(")) {
				const fn = FUNCTIONS[t.v];
				if (!fn) throw new Error(`unknown function "${t.v}"`);
				pos++;
				const args: Expr[] = [];
				if (!isOp(")")) {
					args.push(additive());
					while (isOp(",")) { pos++; args.push(additive()); }
				}
				expectOp(")");
				if (args.length < fn.arity[0] || args.length > fn.arity[1]) throw new Error(`${t.v} takes ${fn.arity[0] === fn.arity[1] ? fn.arity[0] : `${fn.arity[0]}–${fn.arity[1]}`} argument(s)`);
				return { k: "call", fn: t.v, args };
			}
			return { k: "var", name: t.v };
		}
		if (t.v === "(") { const inner = additive(); expectOp(")"); return inner; }
		throw new Error(`unexpected "${t.v}"`);
	}
	function power(): Expr {
		const base = primary();
		if (isOp("^")) { pos++; return { k: "bin", op: "^", a: base, b: unary() }; }
		return base;
	}
	function unary(): Expr {
		if (isOp("-")) { pos++; return { k: "neg", a: unary() }; }
		if (isOp("+")) { pos++; return unary(); }
		return power();
	}
	function multiplicative(): Expr {
		let left = unary();
		while (isOp("*") || isOp("/")) {
			const op = (tokens[pos++] as { v: "*" | "/" }).v;
			left = { k: "bin", op, a: left, b: unary() };
		}
		return left;
	}
	function additive(): Expr {
		let left = multiplicative();
		while (isOp("+") || isOp("-")) {
			const op = (tokens[pos++] as { v: "+" | "-" }).v;
			left = { k: "bin", op, a: left, b: multiplicative() };
		}
		return left;
	}

	if (!tokens.length) throw new Error("empty expression");
	const expr = additive();
	if (pos < tokens.length) throw new Error(`unexpected "${(tokens[pos] as Token).v}"`);
	return expr;
}

/** Free variables of an expression (constants excluded). */
export function freeVars(expr: Expr, into = new Set<string>()): Set<string> {
	switch (expr.k) {
		case "var": if (!(expr.name in CONSTANTS)) into.add(expr.name); break;
		case "neg": freeVars(expr.a, into); break;
		case "bin": freeVars(expr.a, into); freeVars(expr.b, into); break;
		case "call": expr.args.forEach(arg => freeVars(arg, into)); break;
	}
	return into;
}

export function evalExpr(expr: Expr, scope: Readonly<Record<string, number>>): number {
	switch (expr.k) {
		case "num": return expr.v;
		case "var": {
			if (Object.hasOwn(scope, expr.name)) return scope[expr.name]!;
			if (Object.hasOwn(CONSTANTS, expr.name)) return CONSTANTS[expr.name]!;
			return Number.NaN;
		}
		case "neg": return -evalExpr(expr.a, scope);
		case "bin": {
			const a = evalExpr(expr.a, scope), b = evalExpr(expr.b, scope);
			switch (expr.op) {
				case "+": return a + b;
				case "-": return a - b;
				case "*": return a * b;
				case "/": return a / b;
				case "^": return a ** b;
			}
		}
		// falls through (unreachable: exhaustive op switch)
		case "call": return FUNCTIONS[expr.fn]!.f(...expr.args.map(arg => evalExpr(arg, scope)));
	}
}

/** Parse + check variables against an allowed set; returns an error reason or the AST. */
export function checkExpr(source: string, allowed: ReadonlySet<string>): { ok: true; expr: Expr } | { ok: false; reason: string } {
	let expr: Expr;
	try { expr = parseExpr(source); } catch (error) { return { ok: false, reason: (error as Error).message }; }
	const unknown = [...freeVars(expr)].filter(name => !allowed.has(name));
	if (unknown.length) return { ok: false, reason: `unknown variable(s) ${unknown.map(name => `"${name}"`).join(", ")}` };
	return { ok: true, expr };
}
