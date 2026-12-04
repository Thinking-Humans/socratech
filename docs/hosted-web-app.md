# Hosted web app, accounts and the Chrome extension (plan + status)

Owner-approved plan, 2026-12-04. Branch `hosted-web`. Decisions are the
owner's; ask before changing any of them (AGENTS.md "No guessing").

## Decisions

- **Hosted, multi-user** at `app.thinkinghumans.world`. One Socratech container per user (Fly.io Machines + one volume). `LH_HOSTED=1` switches the app.
- **Gateway** in this repo (`hosted/`): GitHub + Google OAuth, invite/allowlist, provisions each user's Fly app, reverse-proxies to it and adds a per-machine secret header (`x-socratech-gateway`). Not `fly-replay`: it cannot carry bodies over 1 MB.
- **Isolation:** each user's Fly app sits on its own custom private network with no public IP; the gateway reaches it through a Flycast address allocated on the gateway's network. Fly's proxy starts a stopped machine on request.
- **BYOK only.** Keys and credentials stay per device and are never synced.
- **Not in hosted v1:** Python/C++ code cells, kernels, marimo check, accelerators, HyperFrames video, the HTML demo builder (Labs only), community plugins, ChatGPT subscription sign-in (loopback redirect), the MCP endpoint, the updater.
- **Hosted features:** uploads replace local-path attachments (`~/uploads/<batch>/…`); Claude Code via a pasted `claude setup-token` token; publishing via a GitHub OAuth repo token injected as a git credential; notebook video as a Labs storyboard played live in the browser (Kokoro TTS in-browser, MP4 export via WebCodecs).
- **Accounts + desktop:** desktop signs in (system browser → loopback callback → device token). **Two-way sync** of notebooks + media, graph ledgers, chats/sessions, settings + prompts + themes + `web-clip/`. Conflicts: **ask each time** (pause that file, show both versions). Automatic: pull on launch and every ~2 min, debounced push.
- **Chrome extension:** select text → Highlight / Underline / Note / Explain. Each becomes a cell (quote, note, source link) in the target notebook (last opened, picker in popup, or New) and is kept for the page (redrawn on revisit). Explain = clip cell + agent cell + Labs visualize, opens the notebook. Signed in → account; signed out → local desktop (localhost + MCP token).
- Defaults taken (owner said "do it now"): desktop keeps HyperFrames video; allowlist via env/file; idle stop 15 min; shared-cpu-1x / 1 GB; no desktop import; backups = Fly volume snapshots.

## Status

| Phase | State |
| --- | --- |
| P1 hosted switch | **Done.** `src/core/hosted.ts`, `src/server/desktop-access.ts` (gateway gate, hosted cross-site check, `hostedConfigProblems`), `proxy.ts`, refusals in code-runner/accelerators/notebook-video/plugins/web subscriptions, `jobs.ts` drops `demo`, teacher hosted note, Labs forced on, `src/server/hosted-idle.ts`, `src/server/uploads.ts` + `app/api/uploads`, `components/hosted.ts`, attach button / drop zone / settings / notebook UI hidden. Tests: `tests/hosted-mode.test.ts`, `tests/hosted-uploads-client.test.ts`. |
| E1 extension (local desktop) | **Done.** `src/core/selection-clip.ts`, `src/server/annotations.ts`, MCP tools `list_notebooks`, `clip_selection`, `page_annotations`, `delete_annotation`; `POST /api/journals/[id]/opened`; notebook `?visualize=`; `extensions/chrome/annotator.js`, popup picker + page-access toggle, context menu. Tests: `tests/selection-clip.test.ts`. Not yet tried in a real Chrome. |
| P2 image | Next: `hosted/Dockerfile`, `fly.toml`; `HOME`, `LH_DATA_DIR`, `LH_AUTH_FILE` on the volume. |
| P3 gateway | OAuth, allowlist, per-user app + network + Flycast (find the API for Flycast allocation), secret injection, GitHub publish token, desktop sign-in, extension account route. Acceptance: user A cannot reach user B; nothing reaches a container except via the gateway. |
| S sync | `/api/sync` manifest (hash + version per file), ledger union merge, conflict "Resolve" dialog, live reload of changed records. |
| P4 browser video | Labs storyboard + Kokoro WASM + WebCodecs MP4; YouTube upload of the browser-made MP4. |
| P5 Claude Code token | Settings field → auth file → CLI env. |

## Open questions for the owner

- An open tab keeps `/api/events` connected, so idle stop never fires while any tab is open, and an SSE reconnect wakes a stopped machine. Proposal: idle = no non-SSE request for N minutes, and the gateway does not wake a machine for `/api/events` alone.
- Test failures that are not from this work: passive-tooltip (Node 22 MockTimers warning), plugin-document-proxy forced-clone (fails on clean HEAD), status-tokens (`text-amber-*` in the WIP `notebook-video-panel.tsx`), pi-ai exports (local env).

## Uncommitted state

The working tree also holds the owner's uncommitted Labs work (`plugins/labs/`, and changes to `chat-handler.ts`, `journal-visualize.ts`, `notebook-video*`, etc.). Hosted work touches some of the same files. Nothing is committed yet.
