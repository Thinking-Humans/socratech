/**
 * Selection clips and page annotations (owner, 2026-12-04): the Chrome
 * extension underlines/highlights a passage, optionally with a note. Each
 * one is kept for the page (redrawn on revisit) AND becomes a cell in the
 * target notebook: the quote, the note, the source link. "Explain with
 * Socratech visualization" also adds an agent cell asking for an
 * explanation, and the notebook runs the Labs visualizer on the clip.
 *
 * Pure: browser-safe.
 */

export const ANNOTATION_STYLES = ["highlight", "underline"] as const;
export type AnnotationStyle = (typeof ANNOTATION_STYLES)[number];

/** A W3C-style text quote anchor: the exact text plus a little context so
 * the same words elsewhere on the page are told apart. */
export interface TextAnchor {
	quote: string;
	prefix: string;
	suffix: string;
}

export interface PageAnnotation extends TextAnchor {
	/** "ann_" + opaque suffix. */
	id: string;
	url: string;
	style: AnnotationStyle;
	note?: string;
	createdAt: string;
	/** Where its cell went (absent when the cell was not created). */
	notebookId?: string;
	cellId?: string;
}

export const MAX_QUOTE_CHARS = 20_000;
export const MAX_NOTE_CHARS = 10_000;
export const ANCHOR_CONTEXT_CHARS = 32;

/** The page identity annotations are keyed by: the URL without its
 * fragment (a #section link is the same page). */
export function annotationPageKey(url: string): string {
	const u = new URL(url);
	if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only http(s) pages can be annotated.");
	u.hash = "";
	return u.toString();
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The cell a selection becomes: the quote as a blockquote, the learner's
 * note under it, then the source link (same shape as page clips). */
export function selectionCellSource(input: { url: string; title: string; quote: string; note?: string; clippedAt: string }): string {
	const quote = input.quote.trim().split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join("\n");
	const safeTitle = oneLine(input.title).replace(/[[\]]/g, "") || input.url;
	const parts = [quote];
	if (input.note?.trim()) parts.push(input.note.trim());
	parts.push(`Source: [${safeTitle}](${input.url}) · clipped ${input.clippedAt.slice(0, 10)}`);
	return parts.join("\n\n");
}

/** The agent cell "Explain with Socratech visualization" adds. */
export function explainPrompt(input: { url: string; title: string; quote: string; note?: string }): string {
	const safeTitle = oneLine(input.title).replace(/[[\]]/g, "") || input.url;
	const quote = input.quote.trim().split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join("\n");
	const question = input.note?.trim() ? `\n\nMy question: ${input.note.trim()}` : "";
	return `Explain this passage from [${safeTitle}](${input.url}) so I understand it, building up any ideas it depends on simplest-first.\n\n${quote}${question}`;
}

/** The notebook URL the extension opens; `run` / `visualize` make the open
 * notebook run the agent cell and the Labs visualizer on the clip cell. */
export function notebookOpenPath(notebookId: string, opts: { run?: string; visualize?: string } = {}): string {
	const params = new URLSearchParams();
	if (opts.run) params.set("run", opts.run);
	if (opts.visualize) params.set("visualize", opts.visualize);
	const query = params.toString();
	return `/notebook/${encodeURIComponent(notebookId)}${query ? `?${query}` : ""}`;
}

/**
 * Find an anchor in page text: every exact occurrence of the quote, scored
 * by how much of the prefix/suffix context matches; the best one wins.
 * Returns the [start, end) offsets, or null when the quote is gone.
 */
export function locateAnchor(text: string, anchor: TextAnchor): { start: number; end: number } | null {
	if (!anchor.quote) return null;
	let best: { start: number; score: number } | null = null;
	for (let at = text.indexOf(anchor.quote); at !== -1; at = text.indexOf(anchor.quote, at + 1)) {
		const before = text.slice(Math.max(0, at - anchor.prefix.length), at);
		const after = text.slice(at + anchor.quote.length, at + anchor.quote.length + anchor.suffix.length);
		const score = commonSuffix(before, anchor.prefix) + commonPrefix(after, anchor.suffix);
		if (!best || score > best.score) best = { start: at, score };
	}
	return best ? { start: best.start, end: best.start + anchor.quote.length } : null;
}

function commonPrefix(a: string, b: string): number {
	let n = 0;
	while (n < a.length && n < b.length && a[n] === b[n]) n++;
	return n;
}

function commonSuffix(a: string, b: string): number {
	let n = 0;
	while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
	return n;
}

/** Validate an annotation request; returns the problems, empty when fine. */
export function annotationInputProblems(input: { quote: string; note?: string; prefix?: string; suffix?: string }): string[] {
	const problems: string[] = [];
	if (!input.quote.trim()) problems.push("The selection is empty.");
	if (input.quote.length > MAX_QUOTE_CHARS) problems.push(`The selection is too long (max ${MAX_QUOTE_CHARS} characters).`);
	if ((input.note?.length ?? 0) > MAX_NOTE_CHARS) problems.push(`The note is too long (max ${MAX_NOTE_CHARS} characters).`);
	if ((input.prefix?.length ?? 0) > 256 || (input.suffix?.length ?? 0) > 256) problems.push("Anchor context is too long.");
	return problems;
}
