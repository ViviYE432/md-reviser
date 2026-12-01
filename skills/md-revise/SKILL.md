---
name: md-revise
description: >-
  Review and revise Markdown documents from batch annotations with full-document
  context. Supports: (1) the MD Reviser visual review panel (embedded MCP App or
  auto-opened local web studio with SSE live sync, highlight comments, AI
  feedback, and inline red/green diffs), (2) inline Markdown annotations
  (<!-- @fix: ... -->, <!-- @revise: ... -->, HTML comments, CriticMarkup
  {>>...<<}) or chat-listed comments, and (3) optional Google Docs comments when
  a Google Docs MCP/plugin is installed. Dispatches a single full-context
  subagent (`md-reviser`) to produce a unified proposal first, then applies only
  user-approved edits.
---

# MD Reviser Workflow (`/md-revise`)

This skill orchestrates full-context document revision from batch user
annotations for **local Markdown** (visual review panel, inline markers, or chat
comments), plus an optional **Google Docs** extension channel.

## Core Rules

1. **Always use a single dedicated `md-reviser` subagent per document.** Do not
   split comments across multiple parallel subagents — one subagent reading the
   entire document guarantees terminology, notation, and logical consistency and
   catches cross-comment conflicts or ripple effects.
   *(If your host platform does not support subagents, follow the exact rules in
   `agents/md-reviser.md` in the current turn after reading the full document.)*
2. **Always two-phase (Propose -> Confirm/Apply).** Never overwrite the user's
   document before they review the proposals, unless they explicitly click
   **Accept** in the visual review panel or confirm in chat.
3. **Reuse the same subagent on follow-ups.** When the user confirms,
   cherry-picks, or asks follow-up questions on specific comments, resume the
   existing `md-reviser` subagent so it retains full document and proposal
   context.
4. **Academic & factual guardrails.** Never fabricate data, numbers,
   experimental results, or citations. Only read external files (tables, `.bib`,
   other chapters) when explicitly referenced in the document or comments.
5. **Match the user's language.** Write AI feedback in the same language as the
   user's comments (English, Chinese, etc.) while keeping the proposed edit in
   the document's original language.

---

## Channel Routing

Determine which channel applies from the user's request:

### Channel A: Visual Review Panel (Preferred for local `.md`)

Works seamlessly in **dual mode**:
- **MCP App hosts** (e.g. Antigravity): opens directly in the embedded side pane.
- **CLI / Desktop hosts** (e.g. Claude Code, Claude Desktop, OpenAI Codex,
  WorkBuddy, DeepSeek Harness): automatically launches a local web server on
  `127.0.0.1` and opens the identical review panel in the user's browser with
  SSE live sync.

Use this channel when:
- The user asks to open/preview/annotate a `.md` file visually, OR
- The user clicked **"Send to AI"** / **"发给 AI 审改"** in the MD Reviser
  panel, OR
- A `.md-reviews/<filename>.review.json` sidecar exists with `open` or
  `followup` comments.

**Steps:**
1. **Opening the panel to annotate**:
   - Call the MCP tool `open_review_panel` with `{"filePath": "<absolute path to .md>"}` (or `{}` to open the file picker).
   - If the tool returns a `webUrl` (browser mode): share the URL with the user.
     If your host supports long-running tool calls and the user is about to
     annotate now, you may optionally call `wait_for_review_submission` with
     `{"filePath": "..."}` so clicking **"Send to AI"** in the browser wakes
     you immediately; otherwise tell the user they can click **"Send to AI"**
     (which copies a ready-to-paste trigger prompt) and paste it here.
2. **Processing pending comments**:
   - Read pending comments via `get_review_comments` (`status: "pending"`).
     - If the user provided a file path, pass `filePath`.
     - If the user simply typed `/md-revise` (or "修改") **without a file path**,
       omit `filePath` — `get_review_comments` automatically resolves the
       document most recently triggered via **"Send to AI"** (or most recently
       reviewed) and returns its `filePath` and pending comments.
   - Dispatch the `md-reviser` subagent (or resume it if already active for this
     file) with:
     - The absolute `filePath` of the `.md` document
     - All pending (`open` and `followup`) comments (`id`, `quote`,
       `contextBefore`, `contextAfter`, `comment`, and `thread`)
     - Instructions to return a strict JSON array of proposals:
       `[{"commentId": "...", "feedback": "...", "originalText": "...", "proposedText": "...", "needsConfirmation": false}]`
   - Call `submit_proposals` with `filePath` and the returned `proposals` array.
     - In **local web mode**, open browser tabs refresh automatically via SSE!
     - In **MCP App mode**, also call `open_review_panel` with `{"filePath": "..."}`
       to refresh the side pane.
   - In chat, give a concise summary of how many proposals were filled in, and
     highlight any cross-comment conflicts, ripple effects, or items flagged
     `needsConfirmation`. Remind the user they can click **Accept / Reject /
     Follow-up** directly in the panel.

### Channel B: Inline MD Annotations or Chat Comment List

Use this when the user references a `.md` file containing inline markers
(`<!-- @fix: ... -->`, `<!-- @revise: ... -->`, non-structural `<!-- ... -->`,
or CriticMarkup `{>>...<<}` / `{==...==}{>>...<<}`) or pastes a list of comments
in chat, without using the visual panel.

**Steps:**
1. **Phase 1 (Proposal)**: Dispatch `md-reviser` with the file path and any chat
   comments. Instruct it to read the entire `.md` file, collect all non-structural
   inline annotations + chat comments, and return a numbered proposal (`#1`,
   `#2`, ...) with location, original excerpt, comment, proposed edit, and
   consistency/conflict notes — **without editing the file yet**.
2. Present the numbered proposal to the user and ask which items to apply or
   adjust (e.g. "apply all", "apply 1, 3, and revise #2 to ...").
3. **Phase 2 (Apply)**: Send the user's decision to the **same** `md-reviser`
   subagent to apply only approved edits, remove only resolved inline markers,
   and return a concise change summary.

### Channel C: Google Docs *(Optional Extension)*

> **Optional**: This channel activates **only** if your host has a Google Docs
> MCP server or plugin installed (e.g., Antigravity's `gdocs` plugin). If no
> Google Docs tool is available, inform the user gracefully and suggest
> exporting the document as Markdown to use Channel A or B.

**Steps (when a Google Docs tool is available):**
1. Fetch the full Google Doc content and its open comments via the installed
   Google Docs tool.
2. **Phase 1 (Proposal)**: Dispatch `md-reviser` with the full document text and
   all comments to produce a numbered revision proposal (`#1`, `#2`, ...).
3. Present the proposal for user confirmation / cherry-picking.
4. **Phase 2 (Apply)**: Apply approved edits and/or post comment replies via the
   Google Docs tool, then report a brief summary.
