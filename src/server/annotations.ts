/**
 * Page annotations + selection clips (owner, 2026-12-04; core in
 * core/selection-clip.ts). Files, under the data dir so account sync
 * carries them:
 *
 *   data/web-clip/last-notebook.json        {id, at}: the notebook last opened in the app
 *   data/web-clip/annotations/<sha>.json    {url, annotations[]} per page (sha of the page key)
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { JournalError } from "../core/journal.ts";
import type { Journal } from "../core/contracts/journal.ts";
import {
	ANCHOR_CONTEXT_CHARS,
	annotationInputProblems,
	annotationPageKey,
	explainPrompt,
	notebookOpenPath,
	selectionCellSource,
	type AnnotationStyle,
	type PageAnnotation,
} from "../core/selection-clip.ts";
import { addJournalCell, createJournal, requireJournal } from "./journals.ts";
import { stores } from "./stores.ts";

function clipDir(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ dataDir, "web-clip");
}

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(value, null, "\t")}\n`);
	fs.renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
	try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; }
	catch { return null; }
}

// --- last-opened notebook ---------------------------------------------------

export function markNotebookOpened(id: string, dataDir: string = PATHS.data, now = new Date()): void {
	requireJournal(id);
	writeJson(path.join(clipDir(dataDir), "last-notebook.json"), { id, at: now.toISOString() });
}

/** The last-opened notebook, if it still exists. */
export function lastOpenedNotebook(dataDir: string = PATHS.data): string | null {
	const saved = readJson<{ id?: unknown }>(path.join(clipDir(dataDir), "last-notebook.json"));
	const id = typeof saved?.id === "string" ? saved.id : null;
	return id && stores.journalStore.getJournal(id) ? id : null;
}

/** Notebooks for the extension's picker, newest activity first. */
export function notebookChoices(dataDir: string = PATHS.data): { lastOpened: string | null; notebooks: Array<{ id: string; title: string; updatedAt: string }> } {
	return {
		lastOpened: lastOpenedNotebook(dataDir),
		notebooks: stores.journalStore.listJournals().map((j) => ({ id: j.id, title: j.title, updatedAt: j.updatedAt })),
	};
}

// --- annotations --------------------------------------------------------------

interface PageFile { url: string; annotations: PageAnnotation[] }

function pageFile(dataDir: string, key: string): string {
	return path.join(clipDir(dataDir), "annotations", `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
}

export function pageAnnotations(url: string, dataDir: string = PATHS.data): PageAnnotation[] {
	const key = annotationPageKey(url);
	const saved = readJson<PageFile>(pageFile(dataDir, key));
	return saved?.url === key && Array.isArray(saved.annotations) ? saved.annotations : [];
}

function savePage(dataDir: string, key: string, annotations: PageAnnotation[]): void {
	const file = pageFile(dataDir, key);
	if (annotations.length === 0) fs.rmSync(file, { force: true });
	else writeJson(file, { url: key, annotations });
}

export function deleteAnnotation(url: string, id: string, dataDir: string = PATHS.data): boolean {
	const key = annotationPageKey(url);
	const before = pageAnnotations(key, dataDir);
	const after = before.filter((a) => a.id !== id);
	if (after.length === before.length) return false;
	savePage(dataDir, key, after);
	return true;
}

// --- selection clip -----------------------------------------------------------

export interface SelectionClipInput {
	url: string;
	title?: string;
	quote: string;
	prefix?: string;
	suffix?: string;
	note?: string;
	style?: AnnotationStyle;
	/** Notebook to add to; absent = the last-opened one (a new one if none). */
	notebookId?: string;
	/** Start a new notebook with this title instead. */
	newNotebookTitle?: string;
	/** Also add an agent cell and ask the open notebook to visualize the clip. */
	explain?: boolean;
	/** Keep the annotation on the page (default true). */
	keep?: boolean;
}

export interface SelectionClipResult {
	notebook: Pick<Journal, "id" | "title">;
	cellId: string;
	agentCellId?: string;
	annotation?: PageAnnotation;
	/** App-relative path to open (runs the explanation when asked). */
	path: string;
}

function targetNotebook(input: SelectionClipInput, dataDir: string, title: string): Journal {
	if (input.newNotebookTitle !== undefined) return createJournal({ title: input.newNotebookTitle.trim() || title });
	if (input.notebookId) return requireJournal(input.notebookId);
	const last = lastOpenedNotebook(dataDir);
	return last ? requireJournal(last) : createJournal({ title });
}

export function clipSelection(input: SelectionClipInput, dataDir: string = PATHS.data, now = new Date()): SelectionClipResult {
	const key = annotationPageKey(input.url);
	const problems = annotationInputProblems(input);
	if (problems.length) throw new JournalError(problems.join(" "), "invalid");
	const title = (input.title ?? "").trim() || new URL(key).hostname;
	const clippedAt = now.toISOString();
	const notebook = targetNotebook(input, dataDir, title);
	const note = input.note?.trim() || undefined;

	let journal = addJournalCell(notebook.id, { role: "aside", source: selectionCellSource({ url: key, title, quote: input.quote, ...(note ? { note } : {}), clippedAt }) });
	const cellId = journal.cells.at(-1)!.id;
	let agentCellId: string | undefined;
	if (input.explain) {
		journal = addJournalCell(notebook.id, { role: "agent", source: explainPrompt({ url: key, title, quote: input.quote, ...(note ? { note } : {}) }) }, cellId);
		agentCellId = journal.cells[journal.cells.findIndex((c) => c.id === cellId) + 1]!.id;
	}

	let annotation: PageAnnotation | undefined;
	if (input.keep !== false) {
		annotation = {
			id: `ann_${randomBytes(6).toString("hex")}`,
			url: key,
			quote: input.quote,
			prefix: (input.prefix ?? "").slice(-ANCHOR_CONTEXT_CHARS),
			suffix: (input.suffix ?? "").slice(0, ANCHOR_CONTEXT_CHARS),
			style: input.style ?? "highlight",
			...(note ? { note } : {}),
			createdAt: clippedAt,
			notebookId: notebook.id,
			cellId,
		};
		savePage(dataDir, key, [...pageAnnotations(key, dataDir), annotation]);
	}

	return {
		notebook: { id: journal.id, title: journal.title },
		cellId,
		...(agentCellId ? { agentCellId } : {}),
		...(annotation ? { annotation } : {}),
		path: notebookOpenPath(journal.id, input.explain ? { run: agentCellId, visualize: cellId } : {}),
	};
}
