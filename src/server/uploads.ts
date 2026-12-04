/**
 * Attachment uploads (hosted owner decision, 2026-12-04). A browser File
 * has no local path, so in the web app the paperclip and drops upload the
 * bytes here and the draft gets the saved path, exactly what the desktop
 * inserts for a local file. The agent's file tools then read it as usual.
 *
 *   ~/uploads/<batch>/<name>                one file
 *   ~/uploads/<batch>/<relative/path/name>  a folder upload keeps its tree
 *
 * Under the server user's home, which is the file tools' default root.
 * One file per request, raw body, capped like journal media.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const BATCH_RE = /^[A-Za-z0-9_-]{6,40}$/;

export class UploadError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UploadError";
	}
}

export function uploadsRoot(home: string = os.homedir()): string {
	return path.join(/* turbopackIgnore: true */ home, "uploads");
}

/** A safe relative path: '/'-separated, no empty/dot segments, no control
 * or reserved characters. The basename is the file's own name. */
export function safeUploadPath(relative: string): string {
	const parts = relative.replace(/\\/g, "/").split("/").filter((p) => p.length > 0);
	if (parts.length === 0 || parts.length > 32) throw new UploadError("The upload needs a file name.");
	for (const part of parts) {
		if (part === "." || part === ".." || part.length > 255 || /[\x00-\x1f\x7f:*?"<>|]/.test(part)) throw new UploadError(`Unusable name in upload path: ${part}`);
	}
	return parts.join("/");
}

export function newUploadBatch(): string {
	return randomUUID().replace(/-/g, "").slice(0, 12);
}

/** Save one uploaded file; returns its absolute path and, for a folder
 * upload, the batch folder that holds the tree. */
export async function saveUpload(
	opts: { relativePath: string; batch?: string; home?: string },
	body: ReadableStream<Uint8Array> | null,
): Promise<{ path: string; folder: string; bytes: number }> {
	if (!body) throw new UploadError("The upload is empty.");
	const batch = opts.batch ?? newUploadBatch();
	if (!BATCH_RE.test(batch)) throw new UploadError("Bad upload batch id.");
	const rel = safeUploadPath(opts.relativePath);
	const folder = path.join(uploadsRoot(opts.home), batch);
	const target = path.join(folder, ...rel.split("/"));
	if (!target.startsWith(folder + path.sep)) throw new UploadError("Upload path escapes its folder.");
	fs.mkdirSync(path.dirname(target), { recursive: true });
	if (fs.existsSync(target)) throw new UploadError(`Already uploaded: ${rel}`);
	const tmp = `${target}.${randomUUID().slice(0, 6)}.part`;
	let bytes = 0;
	const cap = new Transform({
		transform(chunk: Buffer, _enc, done) {
			bytes += chunk.length;
			if (bytes > MAX_UPLOAD_BYTES) done(new UploadError(`Files are capped at ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`));
			else done(null, chunk);
		},
	});
	try {
		await pipeline(Readable.fromWeb(body as never), cap, fs.createWriteStream(tmp, { mode: 0o600 }));
		fs.renameSync(tmp, target);
	} catch (err) {
		fs.rmSync(tmp, { force: true });
		throw err;
	}
	return { path: target, folder, bytes };
}

/** The route: raw body; `x-file-name` (URI-encoded relative path) and an
 * optional `x-upload-batch` that groups a folder's files. */
export async function uploadResponse(request: Request): Promise<Response> {
	const headers = { "Cache-Control": "no-store" };
	const decode = (raw: string | null) => {
		if (!raw) return "";
		try { return decodeURIComponent(raw); } catch { return raw; }
	};
	try {
		const relativePath = decode(request.headers.get("x-file-name"));
		const batch = request.headers.get("x-upload-batch") ?? undefined;
		return Response.json(await saveUpload({ relativePath, batch }, request.body), { headers });
	} catch (err) {
		const status = err instanceof UploadError ? 400 : 500;
		return Response.json({ error: err instanceof Error ? err.message : "Upload failed" }, { status, headers });
	}
}
