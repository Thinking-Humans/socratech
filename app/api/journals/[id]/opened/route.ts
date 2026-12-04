/**
 * POST /api/journals/[id]/opened — the notebook view reports it was opened,
 * so the Chrome extension's clips default to it (owner, 2026-12-04).
 */
import { journalRoute, markNotebookOpened } from "@/src/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
	const { id } = await params;
	return journalRoute(() => {
		markNotebookOpened(id);
		return Response.json({ ok: true });
	});
}
