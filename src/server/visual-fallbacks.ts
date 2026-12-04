/**
 * Visual fallback log (labs plan, owner 2026-11-23): every time a visual is
 * built by an HTML builder instead of a prebuilt lab, one JSON line records
 * the brief and why — the evidence for which lab to build next.
 * File: <data>/visual-fallbacks.jsonl. Logging never fails the caller.
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";

export type VisualFallback = {
	source: "notebook-visualize" | "chat-demo" | "chat-visual";
	title: string;
	brief: string;
	/** Why no lab was used: the lab writer's decline/error, or "teacher chose builder". */
	reason: string;
};

const MAX_BRIEF = 4000;

export function visualFallbackFile(): string {
	return path.join(PATHS.data, "visual-fallbacks.jsonl");
}

export function logVisualFallback(entry: VisualFallback): void {
	try {
		const line = { at: new Date().toISOString(), ...entry, brief: entry.brief.slice(0, MAX_BRIEF) };
		fs.appendFileSync(visualFallbackFile(), `${JSON.stringify(line)}\n`);
	} catch (err) {
		console.error("[visual-fallbacks] could not log:", err);
	}
}
