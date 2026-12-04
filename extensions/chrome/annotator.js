// Page annotator (owner, 2026-12-04): select text → Highlight, Underline,
// Note, or Explain with Socratech visualization. Each becomes a cell in the
// target notebook and is kept for the page, so it is redrawn on revisit.
// Runs only after the learner grants page access in the popup.
// Text model: the concatenated Text nodes under <body>, the same thing
// Range.toString() returns, so anchors captured here and in background.js
// (context menu) agree. locateAnchor mirrors src/core/selection-clip.ts.
(() => {
	if (window.__socratechAnnotator || !document.body || window.top !== window) return;
	window.__socratechAnnotator = true;

	const ANCHOR_CHARS = 32;
	const MARK = "socratech-mark";
	const COLORS = { highlight: "rgba(250, 214, 82, .45)", underline: "transparent" };

	// --- anchoring ----------------------------------------------------------------

	function textNodes() {
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		const nodes = [];
		let offset = 0;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			nodes.push({ node, start: offset });
			offset += node.data.length;
		}
		return { nodes, text: nodes.map((n) => n.node.data).join("") };
	}

	function commonPrefix(a, b) { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; }
	function commonSuffix(a, b) { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; }

	function locateAnchor(text, anchor) {
		if (!anchor.quote) return null;
		let best = null;
		for (let at = text.indexOf(anchor.quote); at !== -1; at = text.indexOf(anchor.quote, at + 1)) {
			const before = text.slice(Math.max(0, at - anchor.prefix.length), at);
			const after = text.slice(at + anchor.quote.length, at + anchor.quote.length + anchor.suffix.length);
			const score = commonSuffix(before, anchor.prefix) + commonPrefix(after, anchor.suffix);
			if (!best || score > best.score) best = { start: at, score };
		}
		return best ? { start: best.start, end: best.start + anchor.quote.length } : null;
	}

	function selectionAnchor() {
		const sel = window.getSelection();
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
		const range = sel.getRangeAt(0);
		if (ui.host.contains(range.commonAncestorContainer)) return null;
		const quote = range.toString();
		if (!quote.trim()) return null;
		const before = document.createRange();
		before.setStart(document.body, 0);
		before.setEnd(range.startContainer, range.startOffset);
		const after = document.createRange();
		after.setStart(range.endContainer, range.endOffset);
		after.setEnd(document.body, document.body.childNodes.length);
		return { quote, prefix: before.toString().slice(-ANCHOR_CHARS), suffix: after.toString().slice(0, ANCHOR_CHARS), rect: range.getBoundingClientRect() };
	}

	// --- drawing ---------------------------------------------------------------------

	/** Wrap [start, end) of the page text in marks; returns them. */
	function wrap(start, end, annotation) {
		const { nodes } = textNodes();
		const marks = [];
		for (const { node, start: nodeStart } of nodes) {
			const nodeEnd = nodeStart + node.data.length;
			if (nodeEnd <= start || nodeStart >= end) continue;
			if (node.parentElement?.closest("script, style, noscript, textarea, " + MARK)) continue;
			let target = node;
			const from = Math.max(0, start - nodeStart);
			const to = Math.min(node.data.length, end - nodeStart);
			if (from > 0) target = target.splitText(from);
			if (to - from < target.data.length) target.splitText(to - from);
			if (!target.data.trim()) continue;
			const mark = document.createElement(MARK);
			mark.dataset.id = annotation.id;
			mark.style.background = COLORS[annotation.style] ?? COLORS.highlight;
			mark.style.borderRadius = "2px";
			mark.style.cursor = "pointer";
			if (annotation.style === "underline") {
				mark.style.textDecoration = "underline 2px rgb(47, 93, 80)";
				mark.style.textUnderlineOffset = "3px";
			}
			if (annotation.note) mark.title = annotation.note;
			target.parentNode.insertBefore(mark, target);
			mark.appendChild(target);
			marks.push(mark);
		}
		return marks;
	}

	function draw(annotation) {
		if (!annotation || document.querySelector(`${MARK}[data-id="${CSS.escape(annotation.id)}"]`)) return;
		const at = locateAnchor(textNodes().text, annotation);
		if (at) wrap(at.start, at.end, annotation);
	}

	function erase(id) {
		for (const mark of document.querySelectorAll(`${MARK}[data-id="${CSS.escape(id)}"]`)) {
			mark.replaceWith(...mark.childNodes);
		}
		document.body.normalize();
	}

	// --- UI (shadow DOM, so page styles cannot reach it) -----------------------

	const ui = (() => {
		const host = document.createElement("socratech-annotator");
		host.style.cssText = "position: fixed; z-index: 2147483647; top: 0; left: 0; display: none;";
		const root = host.attachShadow({ mode: "closed" });
		root.innerHTML = `<style>
			:host { all: initial; }
			.bar { display: flex; gap: 2px; padding: 4px; border-radius: 8px; background: #1e1e1e; color: #ececec; font: 12px/1.2 system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.25); align-items: center; }
			button { all: unset; padding: 5px 8px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
			button:hover, button:focus-visible { background: #3a3a3a; }
			.note { display: none; flex-direction: column; gap: 4px; padding: 6px; margin-top: 4px; border-radius: 8px; background: #1e1e1e; box-shadow: 0 4px 16px rgba(0,0,0,.25); width: 280px; }
			.note.open { display: flex; }
			textarea { all: unset; box-sizing: border-box; width: 100%; min-height: 64px; padding: 6px; border-radius: 6px; background: #2b2b2b; color: #ececec; font: 12px/1.4 system-ui, sans-serif; white-space: pre-wrap; }
			.row { display: flex; gap: 4px; justify-content: flex-end; }
			.status { color: #f2b8b5; padding: 4px 6px; max-width: 280px; display: none; }
			.status.ok { color: #7fbfae; }
			.status.show { display: block; }
			.pop { display: none; flex-direction: column; gap: 4px; padding: 6px; border-radius: 8px; background: #1e1e1e; color: #ececec; font: 12px/1.4 system-ui, sans-serif; width: 260px; box-shadow: 0 4px 16px rgba(0,0,0,.25); }
			.pop.open { display: flex; }
			.pop p { margin: 0; white-space: pre-wrap; }
		</style>
		<div class="bar" part="bar">
			<button data-act="highlight" title="Highlight and add to your notebook">Highlight</button>
			<button data-act="underline" title="Underline and add to your notebook">Underline</button>
			<button data-act="note" title="Add a note">Note…</button>
			<button data-act="explain" title="Add to your notebook and explain it with a visualization">Explain ✦</button>
		</div>
		<div class="note"><textarea placeholder="Your note or question"></textarea>
			<div class="row"><button data-act="save-note">Save</button><button data-act="explain-note">Explain ✦</button></div></div>
		<div class="pop"><p class="pop-note"></p><div class="row"><button data-act="open">Open notebook</button><button data-act="remove">Remove</button></div></div>
		<div class="status"></div>`;
		document.documentElement.appendChild(host);
		const q = (s) => root.querySelector(s);
		return { host, root, bar: q(".bar"), note: q(".note"), textarea: q("textarea"), status: q(".status"), pop: q(".pop"), popNote: q(".pop-note") };
	})();

	let pending = null; // the selection the bar acts on
	let popFor = null; // the annotation the popover shows

	function place(rect) {
		const x = Math.min(Math.max(8, rect.left), window.innerWidth - 300);
		const y = rect.top > 60 ? rect.top - 44 : rect.bottom + 8;
		ui.host.style.left = `${x}px`;
		ui.host.style.top = `${Math.min(Math.max(8, y), window.innerHeight - 50)}px`;
		ui.host.style.display = "block";
	}

	function hide() {
		ui.host.style.display = "none";
		ui.note.classList.remove("open");
		ui.pop.classList.remove("open");
		ui.bar.style.display = "flex";
		ui.status.className = "status";
		pending = null;
		popFor = null;
	}

	function notice(text, ok = false) {
		ui.status.textContent = text;
		ui.status.className = `status show${ok ? " ok" : ""}`;
		ui.host.style.display = "block";
		setTimeout(() => { if (ui.status.textContent === text) hide(); }, ok ? 1800 : 5000);
	}

	const annotations = new Map();

	async function send(style, note, explain) {
		const selection = pending;
		if (!selection) return;
		ui.note.classList.remove("open");
		ui.bar.style.display = "none";
		const reply = await chrome.runtime.sendMessage({ type: "clip-selection", selection: { quote: selection.quote, prefix: selection.prefix, suffix: selection.suffix }, style, note, explain });
		if (!reply?.ok) return notice(reply?.error ?? "Socratech did not answer.");
		if (reply.annotation) {
			annotations.set(reply.annotation.id, reply.annotation);
			draw(reply.annotation);
		}
		window.getSelection()?.removeAllRanges();
		notice(explain ? `Explaining in “${reply.notebook.title}”…` : `Added to “${reply.notebook.title}”.`, true);
	}

	ui.root.addEventListener("click", (event) => {
		const act = event.target.closest?.("button")?.dataset.act;
		if (!act) return;
		event.preventDefault();
		if (act === "highlight" || act === "underline") void send(act, undefined, false);
		else if (act === "explain") void send("highlight", undefined, true);
		else if (act === "note") { ui.note.classList.add("open"); ui.textarea.focus(); }
		else if (act === "save-note") void send("highlight", ui.textarea.value, false);
		else if (act === "explain-note") void send("highlight", ui.textarea.value, true);
		else if (act === "open" && popFor?.notebookId) { void chrome.runtime.sendMessage({ type: "open-notebook", notebookId: popFor.notebookId }); hide(); }
		else if (act === "remove" && popFor) {
			const id = popFor.id;
			void chrome.runtime.sendMessage({ type: "delete-annotation", id }).then((reply) => {
				if (reply?.ok) { erase(id); annotations.delete(id); hide(); }
				else notice(reply?.error ?? "Could not remove it.");
			});
		}
	});
	ui.root.addEventListener("mousedown", (event) => event.stopPropagation());

	document.addEventListener("mouseup", (event) => {
		if (ui.host.contains(event.target)) return;
		setTimeout(() => {
			const anchor = selectionAnchor();
			if (!anchor) {
				// A click on a mark opens its popover (click handler); keep it.
				if (!ui.note.classList.contains("open") && !(event.target.closest?.(MARK) && popFor)) hide();
				return;
			}
			pending = anchor;
			ui.textarea.value = "";
			ui.pop.classList.remove("open");
			ui.bar.style.display = "flex";
			place(anchor.rect);
		}, 0);
	});

	document.addEventListener("click", (event) => {
		const mark = event.target.closest?.(MARK);
		if (!mark || !window.getSelection()?.isCollapsed) return;
		const annotation = annotations.get(mark.dataset.id);
		if (!annotation) return;
		popFor = annotation;
		ui.popNote.textContent = annotation.note || annotation.quote.slice(0, 200);
		ui.bar.style.display = "none";
		ui.note.classList.remove("open");
		ui.pop.classList.add("open");
		place(mark.getBoundingClientRect());
	});

	document.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });

	chrome.runtime.onMessage.addListener((msg) => {
		if (msg?.type === "annotation-added" && msg.annotation) {
			annotations.set(msg.annotation.id, msg.annotation);
			draw(msg.annotation);
			notice("Added to Socratech.", true);
		}
		if (msg?.type === "notice") notice(msg.text);
	});

	// Redraw what was kept for this page. Late-rendered pages get one retry.
	async function redraw() {
		const reply = await chrome.runtime.sendMessage({ type: "page-annotations" }).catch(() => null);
		if (!reply?.ok) return;
		for (const annotation of reply.annotations ?? []) {
			annotations.set(annotation.id, annotation);
			draw(annotation);
		}
	}
	void redraw();
	setTimeout(() => void redraw(), 2500);
})();
