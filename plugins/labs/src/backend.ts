import fs from "node:fs";
import path from "node:path";
import type { PluginBackendContext, PluginModelSpec } from "learnharness-plugin-api";
import { INSTRUCTIONS, parseScene, TOOL_NAME, TOOL_PARAMETERS } from "./scene.ts";
import { standalonePage, writeScene } from "./writer.ts";

/**
 * Labs backend: one synchronous teacher tool. It validates the scene and
 * either acknowledges it (the frontend renderer draws from the call's input)
 * or throws the full list of problems so the teacher fixes them in-turn.
 * No model calls, no background job, no generated markup.
 *
 * Plus one host-called operation, `visualize` (notebook Visualize): one
 * model call writes a scene for a brief, returned as a self-contained page
 * running the same renderer — or `none` so the host falls back to its builder.
 */
export function describeScene(input: unknown): string {
	const { scene } = parseScene(input, "strict");
	const sliders = scene.params.map(p => p.label ? `${p.name} (${p.label})` : p.name);
	return [
		`Rendered lab "${scene.title}" (${scene.lab}) with ${scene.steps.length} step(s). The learner steps through it with Prev/Next/Play.`,
		...scene.steps.map((step, i) => `  ${i + 1}. ${step.say}`),
		sliders.length ? `Sliders the learner can drag: ${sliders.join(", ")}.` : "",
		"Teach with it now: point at specific steps, colors and sliders.",
	].filter(Boolean).join("\n");
}

type VisualizeInput = { brief: string; model: PluginModelSpec };
function visualizeInput(input: unknown): VisualizeInput {
	const raw = (input ?? {}) as Partial<VisualizeInput>;
	if (typeof raw.brief !== "string" || !raw.brief.trim()) throw new Error("visualize needs a brief");
	if (!raw.model || typeof raw.model.provider !== "string" || typeof raw.model.id !== "string") throw new Error("visualize needs a model");
	return { brief: raw.brief, model: raw.model };
}

export function activate(ctx: PluginBackendContext): () => void {
	let assets: { script: string; styles: string } | undefined;
	const pageAssets = () => assets ??= {
		script: fs.readFileSync(path.join(ctx.directory, "standalone.js"), "utf8"),
		styles: fs.readFileSync(path.join(ctx.directory, "styles.css"), "utf8"),
	};
	const disposers = [
		ctx.handle("visualize", async (input) => {
			const { brief, model } = visualizeInput(input);
			const result = await writeScene(ctx.inference, model, brief, ctx.signal);
			if (!("scene" in result)) return result;
			const { script, styles } = pageAssets();
			return { title: result.scene.title, steps: result.scene.steps.length, html: standalonePage(result.scene, script, styles) };
		}),
		ctx.registerInstructions({ agents: ["teacher"], text: INSTRUCTIONS }),
		ctx.registerTools({
			agents: ["teacher"],
			create: () => [{
				name: TOOL_NAME,
				label: "Lab",
				description:
					"Render a prebuilt visual lab in the lesson from a short step-by-step scene script. Instant (no build job). " +
					"Prefer it over demo/visual whenever a listed lab fits.",
				parameters: TOOL_PARAMETERS as never,
				execute: async (_toolCallId: string, input: unknown, signal?: AbortSignal) => {
					if (signal?.aborted || ctx.signal.aborted) throw new Error("Lab tool cancelled");
					const { errors } = parseScene(input, "strict");
					if (errors.length) throw new Error(`Scene not rendered — fix these and call ${TOOL_NAME} again:\n- ${errors.slice(0, 20).join("\n- ")}`);
					return { content: [{ type: "text" as const, text: describeScene(input) }], details: { ok: true } };
				},
			}],
		}),
	];
	return () => disposers.splice(0).forEach(dispose => dispose());
}
