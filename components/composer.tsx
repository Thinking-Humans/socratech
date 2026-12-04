"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ArrowRightIcon, CornerDownLeftIcon, SquareIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * The chat composer — content row ONLY (the persistent rounded shell lives in
 * the chat view's overlay, so the shell can later morph chat → question
 * without remounting).
 *
 * Corner-radius math (concentric with the shell): shell rounded-2xl (16px) −
 * row padding p-1.5 (6px) = button rounded-[10px] = 25% of the 40px button.
 */
/** What one Enter press does, in precedence order: stop a busy stream,
 *  otherwise send the message, otherwise — practice sessions only — fire
 *  the next-problem signal while the between-problems pause is live
 *  (owner round 16: Enter on an EMPTY composer is the go-ahead; typing
 *  anything makes Enter a send again). Pure so the static-render harness
 *  can pin the decision (key events can't be simulated in
 *  renderToStaticMarkup). */
export function enterAction(state: {
	busy: boolean;
	canSend: boolean;
	/** The between-problems pause is live: practice session, nothing
	 *  active, no turn/compaction in flight (the caller's fold). */
	nextProblem?: boolean;
}): "stop" | "send" | "next" | "none" {
	// Composer steering (owner arc 2026-10-03): while a turn runs, typed
	// text makes Enter a STEER (the queue-and-redirect send); Enter with
	// an empty composer stays the stop shortcut. The button itself keeps
	// the square — Stop stays one click away at all times.
	if (state.busy) return state.canSend ? "send" : "stop";
	if (state.canSend) return "send";
	if (state.nextProblem) return "next";
	return "none";
}

/** Formats the server accepts as native image input (submission-images.ts). */
const PASTE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_COMPOSER_IMAGES = 6;
const MAX_COMPOSER_IMAGE_BYTES = 8 * 1024 * 1024;
/** Base64 budget for one send: the dev/desktop server caps request bodies at 26 MB. */
const MAX_COMPOSER_BASE64 = 20 * 1024 * 1024;

/** Append what fits (count and total base64 size); the rest is skipped. */
export function fitComposerImages(current: readonly ImageContent[], added: readonly ImageContent[]): { images: ImageContent[]; skipped: number } {
	const images = [...current];
	let total = images.reduce((sum, image) => sum + image.data.length, 0);
	let skipped = 0;
	for (const image of added) {
		if (images.length >= MAX_COMPOSER_IMAGES || total + image.data.length > MAX_COMPOSER_BASE64) { skipped++; continue; }
		images.push(image);
		total += image.data.length;
	}
	return { images, skipped };
}

/** Clipboard image files (screenshots, copied images) → native image
 *  content. Unsupported formats and oversized files are skipped. */
export function clipboardImageFiles(data: DataTransfer | null): { files: File[]; skipped: number } {
	const images = [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
	const files = images.filter((file) => PASTE_IMAGE_TYPES.includes(file.type) && file.size <= MAX_COMPOSER_IMAGE_BYTES);
	return { files, skipped: images.length - files.length };
}
function fileToImage(file: File): Promise<ImageContent> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const url = String(reader.result);
			resolve({ type: "image", mimeType: file.type, data: url.slice(url.indexOf(",") + 1) });
		};
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
}

/** Thumbnails of the images waiting to be sent, each removable. */
function ComposerImages({ images, onRemove, notice }: { images: readonly ImageContent[]; onRemove: (index: number) => void; notice?: string }) {
	if (!images.length && !notice) return null;
	return (
		<div data-testid="composer-images" className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
			{images.map((image, index) => (
				<div key={index} className="group relative size-14 overflow-hidden rounded-md border border-border bg-muted">
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img src={`data:${image.mimeType};base64,${image.data}`} alt={`Pasted image ${index + 1}`} className="size-full object-cover" draggable={false} />
					<button
						type="button"
						aria-label={`Remove pasted image ${index + 1}`}
						onClick={() => onRemove(index)}
						className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-foreground opacity-80 transition-opacity hover:opacity-100"
					>
						<XIcon className="size-3" />
					</button>
				</div>
			))}
			{notice && <span role="status" className="text-[11px] text-muted-foreground">{notice}</span>}
		</div>
	);
}

/**
 * Session composer with local keystroke state. The owning Chat keeps the
 * current draft in a ref for send/dictation, so typing doesn't rerender the
 * transcript; revision signals explicit parent-driven draft resets.
 */
export function ChatSessionComposer({
	busy,
	value,
	revision,
	onChange,
	onSend,
	onStop,
	sendAllowed,
	dictationActive,
	autoFocus,
	inputRef,
	onEscape,
	placeholder,
	nextProblem,
	onNext,
	pendingInput = false,
	images = [],
	onImagesChange,
}: {
	busy: boolean;
	value: string;
	revision: number;
	onChange: (value: string) => void;
	onSend: () => void;
	onStop: () => void;
	sendAllowed: boolean;
	dictationActive: boolean;
	autoFocus?: boolean;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	placeholder?: string;
	nextProblem?: boolean;
	onNext?: () => void;
	pendingInput?: boolean;
	/** Pasted images waiting for the next send (owned by the chat). */
	images?: readonly ImageContent[];
	onImagesChange?: (images: ImageContent[]) => void;
}) {
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const canSend = sendAllowed && (draft.trim().length > 0 || images.length > 0 || dictationActive || pendingInput);
	// Reads complete asynchronously; the ref keeps several pastes from
	// overwriting each other's additions.
	const imagesRef = useRef(images);
	useLayoutEffect(() => { imagesRef.current = images; }, [images]);
	const [imageNotice, setImageNotice] = useState("");
	const skippedNotice = (skipped: number) => setImageNotice(skipped
		? `${skipped} image${skipped > 1 ? "s" : ""} not added — PNG, JPEG, GIF or WebP, up to ${MAX_COMPOSER_IMAGES} per message and 15 MB in total.`
		: "");
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);

	return (
		<Composer
			busy={busy}
			value={draft}
			onChange={applyDraft}
			onSend={onSend}
			onStop={onStop}
			canSend={canSend}
			autoFocus={autoFocus}
			inputRef={inputRef}
			onEscape={onEscape}
			placeholder={placeholder}
			nextProblem={nextProblem}
			onNext={onNext}
			images={images}
			imageNotice={imageNotice}
			onPasteImages={onImagesChange ? ({ files, skipped }) => {
				void Promise.all(files.map(fileToImage)).then((added) => {
					const fit = fitComposerImages(imagesRef.current, added);
					imagesRef.current = fit.images;
					onImagesChange(fit.images);
					skippedNotice(skipped + fit.skipped);
				}, () => skippedNotice(files.length + skipped));
			} : undefined}
			onRemoveImage={onImagesChange ? (index) => { setImageNotice(""); onImagesChange(imagesRef.current.filter((_, i) => i !== index)); } : undefined}
		/>
	);
}

export function Composer({
	busy,
	value,
	onChange,
	onSend,
	onStop,
	canSend,
	autoFocus,
	inputRef,
	onEscape,
	placeholder = "Ask, answer, or steer the lesson…",
	nextProblem = false,
	onNext,
	defaultDropTarget = true,
	fileInsertion = true,
	images = [],
	imageNotice,
	onPasteImages,
	onRemoveImage,
}: {
	busy: boolean;
	value: string;
	onChange: (v: string) => void;
	onSend: () => void;
	onStop: () => void;
	canSend: boolean;
	autoFocus?: boolean;
	/** The page's handle to the textarea — the dictation-end focus (owner,
	 *  2026-10-01): a run ending hands the cursor to the bare composer. */
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Escape while a dictation runs stops it (STT wave, 2026-09-17). No-op
	 *  when absent — Esc otherwise means nothing in the composer. */
	onEscape?: () => void;
	/** The textarea's placeholder (owner refinement round, 2026-09-24):
	 *  active sessions read "Ask, answer, or steer the lesson…"; the fresh
	 *  new-session page asks the graph view's opening question instead. */
	placeholder?: string;
	/** The practice pause is live (owner round 16): Enter on the empty
	 *  composer fires the next-problem signal instead of doing nothing —
	 *  the keyboard-first move-on. */
	nextProblem?: boolean;
	/** The signal's dispatcher (send({type:"next"})) — the chip and the
	 *  empty-Enter share it. */
	onNext?: () => void;
	/** Neutral plugin composers opt out without changing core defaults. */
	defaultDropTarget?: boolean;
	fileInsertion?: boolean;
	images?: readonly ImageContent[];
	imageNotice?: string;
	/** Image files pasted into the input; absent = pasted images are ignored. */
	onPasteImages?: (pasted: { files: File[]; skipped: number }) => void;
	onRemoveImage?: (index: number) => void;
}) {
	const controller = useOptionalInteractionLayers();
	const act = () => {
		const action = enterAction({ busy, canSend, nextProblem });
		if (action === "stop") onStop();
		else if (action === "send") onSend();
		else if (action === "next") onNext?.();
	};
	const ownInputRef = useRef<HTMLDivElement>(null);
	const editorRef = inputRef ?? ownInputRef;
	return (
		<>
		{onRemoveImage && <ComposerImages images={images} onRemove={onRemoveImage} notice={imageNotice} />}
		<form
			data-testid="composer"
			className="flex items-end gap-1.5 p-1.5"
			onSubmit={(e) => {
				e.preventDefault();
				act();
			}}
		>
			<PathInput
				ref={editorRef}
				value={value}
				onValueChange={onChange}
				onPaste={onPasteImages ? (e) => {
					const pasted = clipboardImageFiles(e.clipboardData);
					if (pasted.files.length || pasted.skipped) onPasteImages(pasted);
				} : undefined}
				defaultDropTarget={defaultDropTarget}
				fileInsertion={fileInsertion}
				onKeyDown={(e) => {
					if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
					// Esc ends dictation before anything else Esc might someday mean
					// here (the dictate decisions: click-again or Esc to stop).
					// stopPropagation claims the Esc (keyboard wave A): the
					// window-level chain must not also abort a turn under us.
					if (e.key === "Escape" && onEscape) {
						controller?.claimEscape(e);
						e.preventDefault();
						e.stopPropagation();
						onEscape();
						return;
					}
					// Chat convention: Enter sends, Shift+Enter is a newline.
					// ⌘/Ctrl+Enter also sends — the universal submit shortcut
					// across every input in the app (thinking field, answers).
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
						e.preventDefault();
						act();
					}
				}}
				placeholder={placeholder}
				autoFocus={autoFocus}
				className="field-sizing-content lh-input max-h-48 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
			/>
			<AttachFilesButton editorRef={editorRef} />
			{/* The button follows the text (owner report 2026-10-03): while
				 a turn runs WITH text typed it stays the SEND affordance
				 (click = steer — steering must be clickable, not Enter-only);
				 only an empty composer morphs it to Stop. ESC keeps its
				 confirm-popup abort in every state, so stop is never
				 unreachable. No tooltip — the ↵ glyph is the affordance
				 (owner, subtlety round 2026-09-25).

				 THE NEXT MORPH (owner round 16 refinement, 2026-10-06): an
				 empty composer in the practice pause morphs the button into
				 a wide green NEXT PROBLEM — the affordance IS the button
				 (click and Enter share one lane), and typing anything
				 returns the regular send. The green is the app's correct-
				 answer register (answered-card's success token). */}
				{nextProblem && !busy && !canSend ? (
					<button
						type="submit"
						data-testid="next-problem-button"
						aria-label="Next problem"
						className="flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-success px-4 font-ui text-xs font-medium uppercase tracking-wide text-background transition-colors hover:bg-success/85"
					>
						Next problem
						<ArrowRightIcon className="size-4" />
					</button>
				) : (
					<button
						type="submit"
						aria-label={busy && !canSend ? "Stop" : "Send"}
						disabled={!busy && !canSend}
						className={cn(
							"flex size-10 shrink-0 items-center justify-center rounded-[10px] transition-colors",
							busy && !canSend
								? "bg-secondary text-foreground hover:bg-accent"
								: "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40",
						)}
					>
						{busy && !canSend ? <SquareIcon className="size-4" /> : <CornerDownLeftIcon className="size-5" />}
					</button>
				)}
		</form>
		</>
	);
}
