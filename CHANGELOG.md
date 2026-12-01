# Changelog

All notable changes to **MD Reviser** will be documented in this file.

## [1.0.1] - 2026-12-01

### Fixed
- **Cross-process "Send to AI" discovery**: Clicking **Send to AI** now persists a lightweight `pending-trigger.json` record and `get_review_comments` accepts an optional `filePath`, so typing bare `/md-revise` in WorkBuddy or any other AI host immediately finds the most recently triggered document — even across separate CLI/MCP processes.
- **Reliable clipboard fallback & copy modal**: Fixed `navigator.clipboard.writeText()` failing after async `fetch` in embedded webviews (e.g. WorkBuddy) by properly falling through to `document.execCommand("copy")` and presenting a one-click Copy Prompt modal whenever programmatic clipboard access is restricted.
- **Cross-process MCP waiter polling**: `wait_for_review_submission` now also detects triggers written by a standalone `md-reviser open` process.

## [1.0.0] - 2026-11-30

### Added
- **Dual-Mode Visual Review Panel**: Works both as an embedded MCP App (Antigravity and MCP-App-capable hosts) and as an automatic local web app (`localhost` with SSE real-time sync) for CLI and desktop agents.
- **Hybrid "Send to AI" Trigger**: Directly wakes active MCP wait sessions (`wait_for_review_submission`), or copies a ready-to-paste prompt to the clipboard when no wait session is active.
- **Bilingual UI & Documentation**: Auto-detected English / Simplified Chinese UI with one-click topbar switcher, plus `README.md` and `README.zh-CN.md`.
- **6-Platform Cross-Platform Support & Installer**: Interactive CLI (`md-reviser init`) and `install.sh` supporting Antigravity, Claude Code, Claude Desktop, OpenAI Codex, WorkBuddy, and DeepSeek Harness (`dsh`).
- **Full-Context Revision Workflow**: Single-subagent `md-reviser` specialist with zero-fabrication academic guardrails, cross-section consistency checks, inline red/green diffs, and clean `.md-reviews/*.review.json` sidecar storage.
- **Optional Google Docs Channel**: Gracefully enabled when the host provides a Google Docs MCP server or plugin, with zero required external dependencies.
- **Example Paper & Reproducible Demo**: Includes `examples/sample-paper.md` with LaTeX math and results table plus an automated Playwright + ffmpeg demo recording pipeline.
