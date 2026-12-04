import type { PluginFrontendContext, PluginToolRenderProps } from "learnharness-plugin-api";
import { drawStage, richText, texBlock } from "./canvas.ts";
import { parseScene, TOOL_NAME, type Scene } from "./scene.ts";

/**
 * Labs frontend: renders the `lab` tool call from its INPUT, live while it
 * streams. The host remounts a tool renderer on every input delta, so each
 * call's lab instance lives in a registry keyed by toolCallId and is only
 * reattached — playback, slider values and animation state survive.
 *
 * Playback: a lab first seen while streaming autoplays from step 1 at
 * reading pace and never advances past the last COMPLETE step (the trailing
 * streamed step may still be growing). A lab loaded from history starts
 * paused on step 1.
 */

const DISPOSE_DELAY_MS = 2000;
const readMs = (say: string) => Math.min(8000, 1600 + say.length * 55);

export class LabInstance {
	readonly root: HTMLElement;
	private readonly doc: Document;
	private scene: Scene | null = null;
	private streaming = true;
	private failed = false;
	private step = 0;
	private playing: boolean;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private values: Record<string, number> = {};
	private readonly seen = new Set<string>();
	private readonly title: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly caption: HTMLElement;
	private readonly formula: HTMLElement;
	private readonly sliders: HTMLElement;
	private readonly counter: HTMLElement;
	private readonly prev: HTMLButtonElement;
	private readonly next: HTMLButtonElement;
	private readonly play: HTMLButtonElement;
	private sliderKey = "";
	private drawnKey = "";
	disposeTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(doc: Document, startsStreaming: boolean) {
		this.doc = doc;
		this.playing = startsStreaming;
		const make = (tag: string, cls: string) => { const node = doc.createElement(tag); node.className = cls; return node; };
		this.root = make("div", "lab");
		this.root.tabIndex = 0;
		this.title = make("div", "lab-title");
		this.stage = make("div", "lab-stage");
		const text = make("div", "lab-text");
		this.caption = make("p", "lab-caption");
		this.caption.setAttribute("aria-live", "polite");
		this.formula = make("div", "lab-formula");
		text.append(this.caption, this.formula);
		this.sliders = make("div", "lab-sliders");
		const controls = make("div", "lab-controls");
		const button = (label: string, aria: string) => { const b = doc.createElement("button"); b.type = "button"; b.className = "lab-btn"; b.textContent = label; b.setAttribute("aria-label", aria); return b; };
		this.prev = button("◀", "Previous step");
		this.next = button("▶", "Next step");
		this.play = button("Play", "Play");
		this.counter = make("span", "lab-counter");
		controls.append(this.prev, this.counter, this.next, this.play);
		this.root.append(this.title, this.stage, text, this.sliders, controls);
		this.prev.addEventListener("click", () => { this.pause(); this.go(this.step - 1); });
		this.next.addEventListener("click", () => { this.pause(); this.go(this.step + 1); });
		this.play.addEventListener("click", () => this.togglePlay());
		this.root.addEventListener("keydown", event => {
			if (event.target instanceof HTMLInputElement) return;
			if (event.key === "ArrowLeft") { this.pause(); this.go(this.step - 1); }
			else if (event.key === "ArrowRight") { this.pause(); this.go(this.step + 1); }
			else if (event.key === " ") this.togglePlay();
			else return;
			event.preventDefault();
		});
	}

	/** Steps the learner may see: while streaming the last one may be partial. */
	private get ready(): number {
		const count = this.scene?.steps.length ?? 0;
		return this.streaming ? Math.max(0, count - 1) : count;
	}

	update(tool: PluginToolRenderProps): void {
		this.streaming = tool.state === "input-streaming";
		this.failed = tool.state === "output-error";
		this.root.classList.toggle("lab-failed", this.failed);
		if (this.failed) {
			this.pause();
			this.title.textContent = "Lab scene had errors — the teacher is fixing it.";
			this.stage.replaceChildren(); this.caption.textContent = ""; this.formula.replaceChildren(); this.sliders.replaceChildren();
			this.root.querySelector(".lab-controls")?.setAttribute("hidden", "");
			return;
		}
		this.root.querySelector(".lab-controls")?.removeAttribute("hidden");
		this.scene = parseScene(tool.input, "lenient").scene;
		this.title.textContent = this.scene.title || "Lab";
		for (const p of this.scene.params) if (!(p.name in this.values)) this.values[p.name] = p.value;
		this.syncSliders();
		if (this.step >= this.scene.steps.length) this.step = Math.max(0, this.scene.steps.length - 1);
		this.render(false);
		this.schedule();
	}

	private syncSliders(): void {
		const params = this.scene?.params ?? [];
		const key = JSON.stringify(params);
		if (key === this.sliderKey) return;
		this.sliderKey = key;
		this.sliders.replaceChildren(...params.map(p => {
			const row = this.doc.createElement("label");
			row.className = "lab-slider";
			const name = this.doc.createElement("span");
			name.className = "lab-slider-name";
			name.append(...richText(this.doc, p.label ?? p.name));
			const input = this.doc.createElement("input");
			input.type = "range";
			input.min = String(p.min); input.max = String(p.max); input.step = String(p.step ?? (p.max - p.min) / 100);
			input.value = String(this.values[p.name] ?? p.value);
			const out = this.doc.createElement("output");
			out.textContent = (Math.round(Number(input.value) * 100) / 100).toString();
			input.addEventListener("input", () => {
				this.values[p.name] = Number(input.value);
				out.textContent = (Math.round(Number(input.value) * 100) / 100).toString();
				this.render(true);
			});
			row.append(name, input, out);
			return row;
		}));
	}

	private render(force: boolean): void {
		const scene = this.scene;
		if (!scene) return;
		const shown = scene.steps[this.step];
		const key = JSON.stringify([scene.view, scene.steps.slice(0, this.step + 1), this.step]);
		if (force || key !== this.drawnKey) {
			this.drawnKey = key;
			if (shown) drawStage(this.doc, this.stage, scene, { step: this.step, values: this.values, seen: this.seen });
		}
		this.caption.replaceChildren(...(shown ? richText(this.doc, shown.say) : []));
		this.formula.replaceChildren(...(shown?.formula ? [texBlock(this.doc, shown.formula)] : []));
		const total = scene.steps.length;
		this.counter.textContent = total ? `${this.step + 1} / ${total}${this.streaming ? "…" : ""}` : "…";
		this.prev.disabled = this.step <= 0;
		this.next.disabled = this.step >= this.ready - 1;
		this.play.textContent = this.playing ? "Pause" : "Play";
	}

	private go(index: number): void {
		const target = Math.max(0, Math.min(index, this.ready - 1));
		if (target === this.step) return;
		this.step = target;
		this.render(false);
	}

	private togglePlay(): void {
		if (this.playing) { this.pause(); return; }
		if (this.step >= this.ready - 1) this.step = -1; // replay from the start
		this.playing = true;
		if (this.step < 0) { this.step = 0; this.render(true); }
		this.render(false);
		this.schedule();
	}

	private pause(): void {
		this.playing = false;
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
		this.play.textContent = "Play";
	}

	/** Advance at reading pace while playing, waiting for streamed steps to complete. */
	private schedule(): void {
		if (!this.playing || this.timer || !this.scene) return;
		const current = this.scene.steps[this.step];
		if (!current) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			if (!this.playing) return;
			if (this.step < this.ready - 1) { this.step++; this.render(false); this.schedule(); }
			else if (!this.streaming) this.pause();
			// else: next step still streaming — update() reschedules when it lands.
		}, readMs(current.say));
	}

	dispose(): void {
		this.pause();
		this.root.remove();
	}
}

export function activate(ctx: PluginFrontendContext): () => void {
	const instances = new Map<string, LabInstance>();
	const unregister = ctx.registerToolRenderer({
		toolName: TOOL_NAME,
		mount(container, tool) {
			const id = tool.toolCallId || "anonymous";
			let instance = instances.get(id);
			if (!instance) { instance = new LabInstance(container.ownerDocument, tool.state === "input-streaming"); instances.set(id, instance); }
			if (instance.disposeTimer) { clearTimeout(instance.disposeTimer); instance.disposeTimer = undefined; }
			container.append(instance.root);
			instance.update(tool);
			const live = instance;
			return () => {
				live.root.remove();
				live.disposeTimer = setTimeout(() => {
					if (instances.get(id) === live) instances.delete(id);
					live.dispose();
				}, DISPOSE_DELAY_MS);
			};
		},
	});
	return () => {
		unregister();
		instances.forEach(instance => instance.dispose());
		instances.clear();
	};
}
