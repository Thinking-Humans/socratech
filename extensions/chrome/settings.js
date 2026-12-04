// Shared by popup, options and the service worker (docs/web-clip.md).
export const DEFAULTS = { server: "http://localhost:3000", token: "", target: "last" };
/** Tried in order when the saved server does not answer: browser mode, then the desktop app's fixed port. */
export const FALLBACK_SERVERS = ["http://localhost:3000", "http://127.0.0.1:47823"];

export async function loadSettings() {
	const saved = await chrome.storage.local.get(["server", "token", "target"]);
	return { ...DEFAULTS, ...saved };
}

/** Clip target (owner, 2026-12-04): "last" (the notebook last opened in
 * Socratech), a notebook id, or "new" (one new notebook, then that one). */
export async function saveTarget(target) {
	await chrome.storage.local.set({ target });
}

/** Origins the annotator may run on (granted on demand). */
export const PAGE_ORIGINS = ["http://*/*", "https://*/*"];

export async function saveSettings(settings) {
	await chrome.storage.local.set({ server: settings.server.replace(/\/+$/, ""), token: settings.token.trim() });
}

/** Only loopback servers: the app's MCP endpoint answers nothing else. */
export function isLoopback(server) {
	try {
		const u = new URL(server);
		return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
	} catch {
		return false;
	}
}
