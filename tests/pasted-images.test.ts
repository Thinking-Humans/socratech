/**
 * Pasted images reach the model: notebook prompts attach the journal images
 * they embed; the chat composer keeps only clipboard images the server accepts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pasted-images-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { withJournalImages } = await import("../src/server/journals.ts");
const { journalMediaDir } = await import("../src/server/journal-media.ts");
const { clipboardImageFiles, fitComposerImages } = await import("../components/composer.tsx");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

test("notebook prompts attach the stored images they embed, latest eight", () => {
	const dir = journalMediaDir("jrnl_a");
	fs.mkdirSync(dir, { recursive: true });
	const names = Array.from({ length: 10 }, (_, i) => `shot-${i}.png`);
	for (const name of names) fs.writeFileSync(path.join(dir, name), "x");
	fs.writeFileSync(path.join(dir, "clip.mp4"), "x");

	assert.equal(withJournalImages("jrnl_a", "no media here"), "no media here");
	assert.equal(withJournalImages("jrnl_a", "![](media/missing.png)"), "![](media/missing.png)", "missing files stay text");

	const text = [...names.map((n) => `![](media/${n})`), "![](media/clip.mp4)", "![](media/shot-9.png)"].join("\n");
	const prompt = withJournalImages("jrnl_a", text);
	assert.ok(typeof prompt === "object");
	assert.equal(prompt.text, text);
	assert.deepEqual(prompt.images.map((i) => i.label), names.slice(2).map((n) => `Image media/${n}:`), "videos skipped, duplicates once, latest 8");
	assert.equal(prompt.images[0]!.file, path.join(dir, "shot-2.png"));
});

test("composer keeps only clipboard images the server accepts", () => {
	const file = (type: string, size = 10) => ({ type, size }) as File;
	const files = [file("image/png"), file("image/jpeg"), file("image/svg+xml"), file("text/plain"), file("image/webp", 9 * 1024 * 1024)];
	const pasted = clipboardImageFiles({ files } as unknown as DataTransfer);
	assert.deepEqual(pasted.files.map((f) => f.type), ["image/png", "image/jpeg"]);
	assert.equal(pasted.skipped, 2, "svg and the oversized webp are reported; plain text is not an image");
	assert.deepEqual(clipboardImageFiles(null), { files: [], skipped: 0 });
});

test("one send stays under the request body limit", () => {
	const image = (mb: number) => ({ type: "image" as const, mimeType: "image/png", data: "A".repeat(mb * 1024 * 1024) });
	const big = fitComposerImages([], [image(8), image(8), image(8)]);
	assert.equal(big.images.length, 2);
	assert.equal(big.skipped, 1);
	const many = fitComposerImages([image(0)], Array.from({ length: 7 }, () => image(0)));
	assert.equal(many.images.length, 6);
	assert.equal(many.skipped, 2);
});
