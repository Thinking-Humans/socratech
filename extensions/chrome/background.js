// Service worker: talks to Socratech's MCP endpoint for the popup, the
// context menu and the page annotator (docs/web-clip.md). Runs here, not in
// the popup, so closing the popup does not cancel a clip.
import { FALLBACK_SERVERS, PAGE_ORIGINS, isLoopback, loadSettings, saveSettings, saveTarget } from "./settings.js";

const MAX_HTML_CHARS = 1_900_000;
const ANNOTATOR_ID = "socratech-annotator";
const ANCHOR_CHARS = 32;

/** Runs in the page (isolated world, after vendor/Readability.js). */
function capturePage() {
	const url = location.href;
	let title = document.title;
	let html = "";
	try {
		const article = new Readability(document.cloneNode(true)).parse();
		if (article?.content) {
			html = article.content;
			title = article.title || title;
		}
	} catch {
		/* fall back to the whole body */
	}
	if (!html) html = document.body?.innerHTML ?? "";
	return { url, title, html };
}

/** Runs in the page: the current selection as a text-quote anchor. Same
 * text model as annotator.js (Range.toString over document.body). */
function captureSelection(anchorChars) {
	const sel = window.getSelection();
	if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
	const range = sel.getRangeAt(0);
	const quote = range.toString();
	if (!quote.trim()) return null;
	const before = document.createRange();
	before.setStart(document.body, 0);
	before.setEnd(range.startContainer, range.startOffset);
	const after = document.createRange();
	after.setStart(range.endContainer, range.endOffset);
	after.setEnd(document.body, document.body.childNodes.length);
	return { url: location.href, title: document.title, quote, prefix: before.toString().slice(-anchorChars), suffix: after.toString().slice(0, anchorChars) };
}

async function capture(tabId) {
	await chrome.scripting.executeScript({ target: { tabId }, files: ["vendor/Readability.js"] });
	const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: capturePage });
	if (!result?.result) throw new Error("Could not read this page.");
	return result.result;
}

async function rpc(server, token, method, params) {
	const res = await fetch(`${server}/api/mcp`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
	});
	if (res.status === 401) throw new Error("Socratech refused the token. Press Connect Claude in Settings → Claude again.");
	if (!res.ok) throw new Error(`Socratech answered HTTP ${res.status}.`);
	const body = await res.json();
	if (body.error) throw new Error(body.error.message ?? "MCP error");
	return body;
}

/** Settings → Claude → Connect Claude: save the token only if this server accepts it. */
async function connect(server, token) {
	if (!isLoopback(server)) throw new Error("Only a Socratech on this computer can connect.");
	const body = await rpc(server, token, "tools/list", {});
	if (!(body.result?.tools ?? []).some((t) => t.name === "import_page_as_notebook")) throw new Error("This server has no web clip tool — update Socratech.");
	await saveSettings({ server, token });
	return { ok: true };
}

/** Call one tool; its first text line is JSON, the rest a human message. */
async function callToolAt(server, token, name, args) {
	const body = await rpc(server, token, "tools/call", { name, arguments: args });
	const textOut = (body.result?.content ?? []).map((c) => c.text).join("\n");
	if (body.result?.isError) throw new Error(textOut || "Socratech refused the request.");
	const [first, ...rest] = textOut.split("\n");
	return { ...JSON.parse(first), message: rest.join("\n") };
}

/** Try the saved server, then the fallbacks; returns the result and the server that answered. */
async function callTool(name, args) {
	const { server, token } = await loadSettings();
	if (!token) throw new Error("Not set up: in Socratech, open Settings → Claude and press Connect Claude.");
	const servers = [server, ...FALLBACK_SERVERS.filter((s) => s !== server)].filter(isLoopback);
	let lastError;
	for (const s of servers) {
		try {
			return { server: s, result: await callToolAt(s, token, name, args) };
		} catch (err) {
			lastError = err;
			// A server that answered (token/refusal) is the right one — stop there.
			if (!(err instanceof TypeError)) break;
		}
	}
	throw lastError ?? new Error("Socratech is not running.");
}

async function clip(tabId) {
	const page = await capture(tabId);
	if (!/^https?:/.test(page.url)) throw new Error("Only http(s) pages can be clipped.");
	const html = page.html.length > MAX_HTML_CHARS ? page.html.slice(0, MAX_HTML_CHARS) : page.html;
	const { server, result } = await callTool("import_page_as_notebook", { url: page.url, title: page.title, html });
	await chrome.tabs.create({ url: `${server}${result.path}` });
	return { ok: true, ...result };
}

/** The target notebook choice as clip_selection arguments. "new" is one-shot:
 * the new notebook becomes the target for the clips that follow. */
async function targetArgs(title) {
	const { target } = await loadSettings();
	if (target === "new") return { newNotebookTitle: title };
	if (target && target !== "last") return { notebookId: target };
	return {};
}

async function clipSelection(selection, opts) {
	if (!selection || !/^https?:/.test(selection.url)) throw new Error("Select some text on an http(s) page first.");
	const args = { ...selection, ...opts, ...(await targetArgs(selection.title)) };
	const { server, result } = await callTool("clip_selection", args);
	const { target } = await loadSettings();
	if (target === "new") await saveTarget(result.notebook.id);
	if (opts.explain) await chrome.tabs.create({ url: `${server}${result.path}` });
	return { ok: true, ...result };
}

// --- annotator registration (needs page access, asked for on demand) -----

async function annotatorRegistered() {
	const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [ANNOTATOR_ID] });
	return scripts.length > 0;
}

async function setAnnotator(enabled) {
	if (enabled) {
		const granted = await chrome.permissions.contains({ origins: PAGE_ORIGINS });
		if (!granted) throw new Error("Page access was not granted.");
		if (!(await annotatorRegistered())) {
			await chrome.scripting.registerContentScripts([{ id: ANNOTATOR_ID, matches: PAGE_ORIGINS, js: ["annotator.js"], runAt: "document_idle", persistAcrossSessions: true }]);
		}
	} else if (await annotatorRegistered()) {
		await chrome.scripting.unregisterContentScripts({ ids: [ANNOTATOR_ID] });
	}
	return { ok: true, enabled };
}

// --- context menu -------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
	chrome.contextMenus.removeAll(() => {
		chrome.contextMenus.create({ id: "socratech-clip", title: "Clip selection to Socratech", contexts: ["selection"] });
		chrome.contextMenus.create({ id: "socratech-explain", title: "Explain with Socratech visualization", contexts: ["selection"] });
	});
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
	if (!tab?.id || (info.menuItemId !== "socratech-clip" && info.menuItemId !== "socratech-explain")) return;
	try {
		const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: captureSelection, args: [ANCHOR_CHARS] });
		const selection = res?.result ?? { url: tab.url, title: tab.title, quote: info.selectionText ?? "", prefix: "", suffix: "" };
		const result = await clipSelection(selection, { explain: info.menuItemId === "socratech-explain", style: "highlight" });
		// Draw it now if the annotator runs on this page.
		chrome.tabs.sendMessage(tab.id, { type: "annotation-added", annotation: result.annotation }).catch(() => {});
	} catch (err) {
		chrome.tabs.sendMessage(tab.id, { type: "notice", text: String(err.message ?? err) }).catch(() => {});
	}
});

// --- messages -------------------------------------------------------------------

const fail = (err) => ({ ok: false, error: err instanceof TypeError ? "Socratech is not running (no answer on localhost)." : String(err.message ?? err) });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
	const ours = sender.id === chrome.runtime.id;
	if (!ours) return;
	if (msg?.type === "connect") {
		// Only from our content script, and only for the page it runs in.
		if (!sender.url || new URL(sender.url).origin !== msg.server) return;
		connect(msg.server, String(msg.token)).then(reply, (err) => reply({ ok: false, error: String(err.message ?? err) }));
		return true;
	}
	const run = (work) => { work().then(reply, (err) => reply(fail(err))); return true; };
	switch (msg?.type) {
		case "clip": return run(() => clip(msg.tabId));
		case "notebooks": return run(async () => ({ ok: true, ...(await callTool("list_notebooks", {})).result, target: (await loadSettings()).target }));
		case "set-target": return run(async () => { await saveTarget(String(msg.target)); return { ok: true }; });
		case "annotator-state": return run(async () => ({ ok: true, enabled: await annotatorRegistered() }));
		case "set-annotator": return run(() => setAnnotator(Boolean(msg.enabled)));
		// From the annotator content script: the page is the sender's own tab.
		case "clip-selection": {
			if (!sender.tab || !sender.url) return;
			return run(() => clipSelection({ ...msg.selection, url: sender.url, title: sender.tab.title ?? "" }, { style: msg.style, note: msg.note, explain: Boolean(msg.explain) }));
		}
		case "page-annotations": {
			if (!sender.url) return;
			return run(async () => ({ ok: true, ...(await callTool("page_annotations", { url: sender.url })).result }));
		}
		case "delete-annotation": {
			if (!sender.url) return;
			return run(async () => ({ ok: true, ...(await callTool("delete_annotation", { url: sender.url, id: String(msg.id) })).result }));
		}
		case "open-notebook": {
			return run(async () => {
				const { server } = await loadSettings();
				await chrome.tabs.create({ url: `${server}/notebook/${encodeURIComponent(String(msg.notebookId))}` });
				return { ok: true };
			});
		}
		default: return;
	}
});
