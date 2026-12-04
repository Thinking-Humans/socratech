"use client";

import { useSyncExternalStore } from "react";
import { directoryReferencePath } from "@/src/core";

/** Hosted mode in the browser (owner, 2026-12-04): the root layout stamps
 * `data-lh-hosted="1"` on <html> from the server's LH_HOSTED. */
export function isHostedClient(): boolean {
	return typeof document !== "undefined" && document.documentElement.dataset.lhHosted === "1";
}

const noSubscribe = () => () => {};
export function useHosted(): boolean {
	return useSyncExternalStore(noSubscribe, isHostedClient, () => false);
}

/** Hosted only (approved scope): attachments upload instead of passing
 * local paths. Plain browser mode keeps explaining desktop-only paths. */
export function canUploadAttachments(): boolean {
	return typeof window !== "undefined" && !window.lh?.getPathForFile && isHostedClient();
}

export const UPLOAD_NOTICE = "Files you attach are uploaded to your Socratech workspace.";

async function uploadOne(file: File, relativePath: string, batch?: string): Promise<{ path: string; folder: string }> {
	const res = await fetch("/api/uploads", {
		method: "POST",
		headers: { "x-file-name": encodeURIComponent(relativePath), ...(batch ? { "x-upload-batch": batch } : {}) },
		body: file,
	});
	const body = await res.json().catch(() => ({})) as { path?: string; folder?: string; error?: string };
	if (!res.ok || !body.path || !body.folder) throw new Error(body.error ?? `Upload failed (${res.status})`);
	return { path: body.path, folder: body.folder };
}

function batchId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Upload files, each on its own (one path per file). */
export async function uploadAttachmentFiles(files: Iterable<File>): Promise<{ paths: string[]; errors: string[] }> {
	const paths: string[] = [];
	const errors: string[] = [];
	for (const file of files) {
		try { paths.push((await uploadOne(file, file.name)).path); }
		catch (err) { errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`); }
	}
	return { paths, errors };
}

/** Upload a picked folder (webkitdirectory) as one tree; returns its path. */
export async function uploadAttachmentFolder(files: Iterable<File>): Promise<{ path?: string; errors: string[] }> {
	const batch = batchId();
	const errors: string[] = [];
	let folder: string | undefined;
	let top: string | undefined;
	for (const file of files) {
		const rel = file.webkitRelativePath || file.name;
		top ??= rel.includes("/") ? rel.split("/")[0] : undefined;
		try { folder = (await uploadOne(file, rel, batch)).folder; }
		catch (err) { errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`); }
	}
	if (!folder) return { errors };
	return { path: directoryReferencePath(top ? `${folder}/${top}` : folder), errors };
}
