/**
 * Chrome extension selection clips and page annotations (owner,
 * 2026-12-04): quote + note + source link become a cell in the target
 * notebook (last opened by default), the passage is kept for the page,
 * and Explain adds an agent cell and asks the notebook to visualize.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-selection-clip-"));
process.env.LH_DATA_DIR = path.join(TMP, "data");
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const core = await import("../src/core/selection-clip.ts");
const ann = await import("../src/server/annotations.ts");
const { createJournal } = await import("../src/server/journals.ts");
const { createGymMcpServer } = await import("../src/server/mcp.ts");
const { stores } = await import("../src/server/stores.ts");

const URL_ = "https://example.com/article#part-2";
const PAGE_KEY = "https://example.com/article";

describe("selection-clip core", () => {
	it("keys pages without the fragment and refuses non-web pages", () => {
		assert.equal(core.annotationPageKey(URL_), PAGE_KEY);
		assert.throws(() => core.annotationPageKey("file:///etc/passwd"));
	});

	it("builds the cell: blockquote, note, source link", () => {
		const source = core.selectionCellSource({ url: PAGE_KEY, title: "An [odd] title", quote: "line one\nline two", note: " why? ", clippedAt: "2026-12-04T10:00:00Z" });
		assert.equal(source, "> line one\n> line two\n\nwhy?\n\nSource: [An odd title](https://example.com/article) · clipped 2026-12-04");
	});

	it("explain prompt carries the quote and the learner's question", () => {
		const prompt = core.explainPrompt({ url: PAGE_KEY, title: "T", quote: "E = mc^2", note: "where does c^2 come from?" });
		assert.match(prompt, /^Explain this passage from \[T\]\(https:\/\/example\.com\/article\)/);
		assert.match(prompt, /> E = mc\^2/);
		assert.match(prompt, /My question: where does c\^2 come from\?/);
	});

	it("open path asks for run and visualize only when given", () => {
		assert.equal(core.notebookOpenPath("jrnl_1"), "/notebook/jrnl_1");
		assert.equal(core.notebookOpenPath("jrnl_1", { run: "cell_a", visualize: "cell_b" }), "/notebook/jrnl_1?run=cell_a&visualize=cell_b");
	});

	it("locates the right occurrence by its context, or null when gone", () => {
		const text = "the cat sat. later the cat ran away. the cat";
		const second = core.locateAnchor(text, { quote: "the cat", prefix: "later ", suffix: " ran" });
		assert.deepEqual(second, { start: 19, end: 26 });
		assert.deepEqual(core.locateAnchor(text, { quote: "the cat", prefix: "", suffix: " sat" }), { start: 0, end: 7 });
		assert.equal(core.locateAnchor(text, { quote: "the dog", prefix: "", suffix: "" }), null);
	});

	it("validates sizes", () => {
		assert.deepEqual(core.annotationInputProblems({ quote: "ok" }), []);
		assert.equal(core.annotationInputProblems({ quote: "  " }).length, 1);
		assert.equal(core.annotationInputProblems({ quote: "x".repeat(core.MAX_QUOTE_CHARS + 1) }).length, 1);
	});
});

describe("clipSelection", () => {
	it("goes to the last-opened notebook, keeps the annotation, and redraw data round-trips", () => {
		const a = createJournal({ title: "Physics" });
		createJournal({ title: "Other" });
		ann.markNotebookOpened(a.id);
		assert.equal(ann.lastOpenedNotebook(), a.id);
		const r = ann.clipSelection({ url: URL_, title: "Article", quote: "mass is energy", prefix: "says that ", suffix: " at rest", note: "check units", style: "underline" });
		assert.equal(r.notebook.id, a.id);
		assert.equal(r.path, `/notebook/${a.id}`);
		const cell = stores.journalStore.getJournal(a.id)!.cells.find((c) => c.id === r.cellId)!;
		assert.equal(cell.role, "aside");
		assert.equal(cell.publish, false, "clipped text stays private by default");
		assert.match(cell.source, /^> mass is energy\n\ncheck units\n\nSource: \[Article\]\(https:\/\/example\.com\/article\)/);
		const kept = ann.pageAnnotations("https://example.com/article#elsewhere");
		assert.equal(kept.length, 1);
		assert.deepEqual({ quote: kept[0]!.quote, style: kept[0]!.style, notebookId: kept[0]!.notebookId, cellId: kept[0]!.cellId }, { quote: "mass is energy", style: "underline", notebookId: a.id, cellId: r.cellId });
		assert.equal(ann.deleteAnnotation(URL_, kept[0]!.id), true);
		assert.deepEqual(ann.pageAnnotations(URL_), []);
		assert.equal(stores.journalStore.getJournal(a.id)!.cells.some((c) => c.id === r.cellId), true, "removing the highlight keeps the cell");
	});

	it("explain adds an agent cell right after the clip and a run+visualize path", () => {
		const nb = createJournal({ title: "Explain target" });
		const r = ann.clipSelection({ url: URL_, title: "Article", quote: "entropy only grows", notebookId: nb.id, explain: true, keep: false });
		const cells = stores.journalStore.getJournal(nb.id)!.cells;
		const at = cells.findIndex((c) => c.id === r.cellId);
		assert.equal(cells[at + 1]!.id, r.agentCellId);
		assert.equal(cells[at + 1]!.role, "agent");
		assert.equal(r.path, `/notebook/${nb.id}?run=${r.agentCellId}&visualize=${r.cellId}`);
		assert.equal(r.annotation, undefined);
	});

	it("new notebook target, and a new notebook when nothing was opened yet", () => {
		const r = ann.clipSelection({ url: URL_, title: "Fresh", quote: "q", newNotebookTitle: "" });
		assert.equal(stores.journalStore.getJournal(r.notebook.id)!.title, "Fresh");
		assert.throws(() => ann.clipSelection({ url: URL_, quote: "q", notebookId: "jrnl_missing" }));
	});
});

describe("extension MCP tools", () => {
	async function client() {
		const server = createGymMcpServer();
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		await server.connect(serverSide);
		const c = new Client({ name: "test", version: "0" });
		await c.connect(clientSide);
		return async (name: string, args: Record<string, unknown>) => {
			const r = (await c.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
			const text = r.content.map((x) => x.text).join("\n");
			return { isError: r.isError === true, json: r.isError ? null : JSON.parse(text.split("\n")[0]!), text };
		};
	}

	it("list_notebooks, clip_selection, page_annotations, delete_annotation", async () => {
		const call = await client();
		const nb = createJournal({ title: "MCP target" });
		ann.markNotebookOpened(nb.id);
		const list = await call("list_notebooks", {});
		assert.equal(list.json.lastOpened, nb.id);
		assert.ok(list.json.notebooks.some((n: { id: string }) => n.id === nb.id));
		const clip = await call("clip_selection", { url: "https://mcp.example/page", title: "P", quote: "selected words", prefix: "a ", suffix: " b" });
		assert.equal(clip.isError, false, clip.text);
		assert.equal(clip.json.notebook.id, nb.id);
		const kept = await call("page_annotations", { url: "https://mcp.example/page" });
		assert.equal(kept.json.annotations.length, 1);
		const removed = await call("delete_annotation", { url: "https://mcp.example/page", id: kept.json.annotations[0].id });
		assert.equal(removed.isError, false);
		assert.equal((await call("delete_annotation", { url: "https://mcp.example/page", id: "ann_none" })).isError, true);
		assert.equal((await call("clip_selection", { url: "https://mcp.example/page", quote: "  " })).isError, true);
	});
});
