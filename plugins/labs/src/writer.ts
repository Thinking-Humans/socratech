import type { PluginInference, PluginModelSpec } from "learnharness-plugin-api";
import { CATALOG, LIMITS, parseScene, TOOL_PARAMETERS, type Scene } from "./scene.ts";

/**
 * Scene writer for requests outside a teacher turn (notebook Visualize):
 * one plain model call returns the scene as JSON; one repair call if it
 * fails validation. A brief no lab fits returns `none`, so the caller can
 * fall back to its HTML builder.
 */

export const WRITER_SYSTEM_PROMPT = `You write scene scripts for "Labs", prebuilt visual instruments that render instantly.

Available labs:
${CATALOG.map(line => `- ${line}`).join("\n")}

Reply with ONE JSON object and nothing else (no prose, no code fence):
- a scene matching the JSON Schema below, or
- {"none": "<one-line reason>"} when no listed lab can show the idea well.

Writing a scene:
- 3–8 steps, one idea each, concrete case first. Each step's "say" is one short caption (KaTeX inline math as $…$) read while the picture changes; put the main formula in "formula" (TeX, no $).
- Objects persist across steps; add new ones per step, "highlight" an object for one step, "remove" to clear it.
- Give points ids and reuse them as positions, so geometry stays consistent. Ids must be defined in an earlier op before use.
- Add params (sliders, at most ${LIMITS.params}) when dragging builds intuition; use their names in coordinates and fn expressions.
- Pick "view" so everything fits with a little margin.

JSON Schema:
${JSON.stringify(TOOL_PARAMETERS)}`;

export type WriteResult = { scene: Scene } | { none: string } | { error: string };

/** The JSON object in a reply, tolerating a code fence or stray prose. */
export function extractJson(reply: string): unknown {
	const from = reply.indexOf("{"), to = reply.lastIndexOf("}");
	if (from < 0 || to <= from) return undefined;
	try { return JSON.parse(reply.slice(from, to + 1)); } catch { return undefined; }
}

/** Classify one reply: a valid scene, a decline, or the problems to repair. */
export function readReply(reply: string): WriteResult | { errors: string[] } {
	const json = extractJson(reply);
	if (json === undefined) return { errors: ["the reply was not one JSON object"] };
	if (typeof json === "object" && json && typeof (json as { none?: unknown }).none === "string") return { none: (json as { none: string }).none };
	const { scene, errors } = parseScene(json, "strict");
	return errors.length ? { errors } : { scene };
}

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
	return message.content.filter(block => block.type === "text").map(block => block.text ?? "").join("");
}

export async function writeScene(inference: PluginInference, model: PluginModelSpec, brief: string, signal?: AbortSignal): Promise<WriteResult> {
	const messages: Parameters<PluginInference["complete"]>[0]["context"]["messages"] = [{ role: "user", content: brief, timestamp: Date.now() }];
	for (let attempt = 0; attempt < 2; attempt++) {
		const message = await inference.complete({ model, purpose: "user", context: { systemPrompt: WRITER_SYSTEM_PROMPT, messages }, signal });
		if (message.stopReason === "error" || message.stopReason === "aborted") return { error: message.errorMessage ?? `model ${message.stopReason}` };
		const reply = textOf(message);
		const result = readReply(reply);
		if (!("errors" in result)) return result;
		if (attempt === 1) return { error: `scene still invalid: ${result.errors.slice(0, 3).join("; ")}` };
		messages.push(message, { role: "user", content: `Fix these problems and reply with the corrected JSON only:\n- ${result.errors.slice(0, 20).join("\n- ")}`, timestamp: Date.now() });
	}
	return { error: "unreachable" };
}

/** A self-contained dark page that runs the shared renderer on one scene. */
export function standalonePage(scene: Scene, script: string, styles: string): string {
	const safe = (text: string) => text.replace(/<\/(script|style)/gi, "<\\/$1");
	const title = scene.title.replace(/[<>&"]/g, c => `&#${c.charCodeAt(0)};`);
	return `<!doctype html>
<html class="dark" lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/katex.min.css">
<style>
html, body { margin: 0; background: #14161b; color: #e8e8e8; font-family: system-ui, sans-serif; }
#lab-root { padding: 12px; }
#lab-root .lab { --foreground: #e8e8e8; --muted-foreground: #9aa0a6; --border: #ffffff1a; --card: transparent; max-width: none; border: 0; padding: 0; }
.lab-btn { color: inherit; }
${safe(styles)}
</style></head>
<body><div id="lab-root"></div>
<script id="lab-scene" type="application/json">${safe(JSON.stringify(scene))}</script>
<script>${safe(script)}</script>
</body></html>`;
}
