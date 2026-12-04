/**
 * POST /api/uploads — one attachment file (raw body) for the web app, where
 * a browser File has no local path. `x-file-name`: URI-encoded name or
 * relative path; `x-upload-batch`: groups a folder upload. → {path, folder, bytes}.
 *
 * Exempt from proxy.ts (its body clone truncates large uploads), so the
 * identical API policy runs here first, before any body work.
 */
import { apiRequestRefusal, uploadResponse } from "@/src/server";

export const dynamic = "force-dynamic";

const refusal = (req: Request) => {
	const error = apiRequestRefusal(req);
	return error ? Response.json({ error }, { status: 403, headers: { "Cache-Control": "no-store" } }) : undefined;
};

export async function POST(req: Request) {
	return refusal(req) ?? uploadResponse(req);
}

export async function GET(req: Request) {
	return refusal(req) ?? new Response(null, { status: 405 });
}
