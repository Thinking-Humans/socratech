import { PAGE_ORIGINS } from "./settings.js";

const button = document.getElementById("clip");
const status = document.getElementById("status");
const target = document.getElementById("target");
const annotate = document.getElementById("annotate");
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
document.getElementById("title").textContent = tab?.title ?? "";
document.getElementById("options").addEventListener("click", (e) => {
	e.preventDefault();
	chrome.runtime.openOptionsPage();
});

const showError = (text) => { status.className = "err"; status.textContent = text; };

// Target notebook picker: last opened (default), any notebook, or a new one.
async function loadTargets() {
	const reply = await chrome.runtime.sendMessage({ type: "notebooks" });
	if (!reply?.ok) { showError(reply?.error ?? "Socratech did not answer."); return; }
	const last = reply.notebooks.find((n) => n.id === reply.lastOpened);
	target.replaceChildren();
	const add = (value, label) => { const o = document.createElement("option"); o.value = value; o.textContent = label; target.append(o); };
	add("last", last ? `Last opened: ${last.title}` : "Last opened notebook (none yet → new)");
	add("new", "New notebook (from this page)");
	for (const n of reply.notebooks) add(n.id, n.title);
	target.value = [...target.options].some((o) => o.value === reply.target) ? reply.target : "last";
}
target.addEventListener("change", () => { void chrome.runtime.sendMessage({ type: "set-target", target: target.value }); });
void loadTargets();

// Page annotator: needs access to pages, asked for here (a user gesture).
const state = await chrome.runtime.sendMessage({ type: "annotator-state" });
annotate.checked = state?.enabled === true;
annotate.addEventListener("change", async () => {
	if (annotate.checked) {
		const granted = await chrome.permissions.request({ origins: PAGE_ORIGINS });
		if (!granted) { annotate.checked = false; return; }
	}
	const reply = await chrome.runtime.sendMessage({ type: "set-annotator", enabled: annotate.checked });
	if (!reply?.ok) { annotate.checked = !annotate.checked; showError(reply?.error ?? "Failed."); return; }
	if (annotate.checked && tab?.id) {
		// Start on the current page now; later pages get it automatically.
		await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["annotator.js"] }).catch(() => {});
	}
	if (!annotate.checked) await chrome.permissions.remove({ origins: PAGE_ORIGINS }).catch(() => {});
});

button.addEventListener("click", async () => {
	button.disabled = true;
	status.className = "";
	status.textContent = "Reading the page…";
	const result = await chrome.runtime.sendMessage({ type: "clip", tabId: tab.id });
	if (result?.ok) {
		status.textContent = `Added “${result.title}” (${result.cells} cells).\n${result.message ?? ""}`;
	} else {
		showError(result?.error ?? "Failed.");
		button.disabled = false;
	}
});
