# MD Reviser

<p align="center">
  <strong>Google Docs-style visual Markdown review &amp; full-context AI revision studio — across 6 AI agent platforms.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/MCP-App%20%2B%20Local%20Web-purple.svg" alt="Dual-Mode MCP App + Local Web" />
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/lang-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-red.svg" alt="简体中文" /></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

---

## Demo

![MD Reviser Demo](docs/assets/demo.gif)

> Highlight passages in any Markdown document (with KaTeX math & GFM tables), batch your comments, send them to a **single full-context AI subagent**, inspect inline red/green diffs, and click **Accept / Reject / Follow-up** — all without polluting your `.md` file.

---

## Why MD Reviser?

Editing long-form Markdown — academic papers, RFCs, technical specs, or blog posts — with AI usually breaks down in two ways:
1. **Fragmented edits**: pasting one paragraph at a time loses global notation, terminology, and logical flow across sections.
2. **Messy diffs**: letting an agent rewrite an entire file in one shot makes it hard to audit what changed or cherry-pick individual edits.

**MD Reviser** fixes both:
- **Google Docs-style Visual Review Panel**: Highlight text directly on rendered Markdown (with KaTeX `$$...$$` / `$...$` math and tables), add margin comments, and click **Send to AI**.
- **Single Full-Context Subagent**: One dedicated `md-reviser` subagent reads the **entire document** before drafting unified proposals — catching cross-section notation mismatches (e.g. $\tau_{\text{gate}}$ vs $\lambda$) and refusing to fabricate missing data (`Needs Confirmation`).
- **Inline Red/Green Diffs**: Review every proposal card with **✓ Accept** (surgically patches your `.md` file), **✕ Reject**, or **💬 Follow-up** for multi-turn refinement.
- **Clean Sidecar Storage**: Comments, threads, and proposals live in `<docDir>/.md-reviews/<filename>.review.json`, keeping your Markdown files 100% clean.
- **Bilingual UI (EN / 中文)**: Automatically follows your browser language with a one-click topbar toggle.

---

## Cross-Platform Support (6 Platforms)

MD Reviser uses a **Dual-Mode Architecture** so you get the exact same visual review experience everywhere:

| Platform | Visual Panel Mode | Auto-Configured by `init` |
| :--- | :--- | :--- |
| **Antigravity** | Native MCP App (embedded side pane) | Plugin (`plugin.json` + MCP + Skill + Subagent) |
| **Claude Code** | Local Web Studio (`127.0.0.1` + SSE live sync) | MCP (`~/.claude.json`) + Skill + Subagent + `.claude-plugin/` |
| **Claude Desktop** | Local Web Studio (`127.0.0.1` + SSE live sync) | MCP (`claude_desktop_config.json`) |
| **OpenAI Codex** | Local Web Studio (`127.0.0.1` + SSE live sync) | MCP (`~/.codex/config.toml`) + Skill |
| **WorkBuddy** | Local Web Studio (`127.0.0.1` + SSE live sync) | MCP (`~/.workbuddy/mcp.json`) + Skill + Subagent |
| **DeepSeek Harness (`dsh`)** | Local Web Studio (`127.0.0.1` + SSE live sync) | MCP (`~/.dsh/mcp.json`) + Skill + Subagent |

### Hybrid "Send to AI" Trigger
- **In MCP App hosts** (e.g. Antigravity): Clicking **✨ Send to AI** posts the review instruction directly into the active chat session.
- **In Local Web Studio** (CLI / Desktop hosts):
  - If your agent is waiting via `wait_for_review_submission`, clicking **✨ Send to AI** wakes the agent immediately.
  - Otherwise, it copies a concise, ready-to-paste trigger prompt to your clipboard — paste once to start the revision pass, and proposals appear live in your browser via **SSE**.

---

## Quick Start

### Option 1: One-Line Installer (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/ViviYE432/md-reviser/main/install.sh | bash
```

### Option 2: Run via `npx` directly from GitHub

```bash
npx github:ViviYE432/md-reviser init
```

### Option 3: Clone & Install Locally

```bash
git clone https://github.com/ViviYE432/md-reviser.git
cd md-reviser
npm install
npm run build:ui
node bin/md-reviser.mjs init
```

### Useful CLI Commands

```bash
# Check detection & installation status across all 6 platforms
node bin/md-reviser.mjs status

# Non-interactive install for specific platforms
node bin/md-reviser.mjs init --platforms antigravity,claude-code,codex

# Open any Markdown file immediately in the standalone Local Web Studio
node bin/md-reviser.mjs open examples/sample-paper.md
```

---

## Try It in 30 Seconds

We include a sample academic paper draft at [`examples/sample-paper.md`](examples/sample-paper.md):

1. Open the sample paper in the review panel:
   - In your AI host, ask: *"Open `examples/sample-paper.md` in MD Reviser"* (or run `node bin/md-reviser.mjs open examples/sample-paper.md`).
2. Highlight 2–3 passages and add comments (for example, ask to tighten the Abstract phrasing, check the $\lambda$ vs $\tau_{\text{gate}}$ symbol in Section 3, or ask for a latency breakdown).
3. Click **✨ Send to AI** — watch the full-context `md-reviser` agent return unified proposals with red/green diffs and `Needs Confirmation` guardrails.
4. Click **✓ Accept** on the edits you like and see your `.md` file update immediately.

---

## Three Input Channels

1. **Channel A — Visual Review Panel (Recommended)**: Embedded MCP App or Local Web Studio with highlights, threads, and red/green diffs.
2. **Channel B — Inline Markdown & Chat Fallback**: Works with inline markers (`<!-- @fix: ... -->`, `<!-- @revise: ... -->`, HTML comments, CriticMarkup `{>>...<<}`) or comment lists pasted in chat.
3. **Channel C — Google Docs *(Optional Extension)***: Automatically activates only if your host has a Google Docs MCP server or plugin installed; zero required external dependencies otherwise.

---

## Architecture

```
md-reviser/
├── server/
│   ├── core.mjs          # Shared review engine, sidecar I/O, diff apply, waiter bus
│   ├── web-server.mjs    # Local HTTP + SSE server (127.0.0.1) + auto browser open
│   ├── index.mjs         # Dual-mode MCP stdio server (MCP App + Web fallback)
│   ├── build-ui.mjs      # esbuild single-file HTML bundler (with KaTeX fonts)
│   └── ui/               # Bilingual (EN/ZH) visual review panel + dark mode
├── adapters/
│   └── platforms.mjs     # Idempotent installers for all 6 AI platforms
├── bin/md-reviser.mjs    # CLI: init, open, serve, status, uninstall
├── skills/md-revise/     # Cross-platform /md-revise workflow skill
├── agents/md-reviser.md  # Full-context revision specialist subagent
├── examples/             # Sample academic paper for instant trial
└── scripts/              # Automated Playwright + ffmpeg demo recorder
```

---

## License

[MIT](LICENSE)
