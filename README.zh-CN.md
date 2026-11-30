# MD Reviser

<p align="center">
  <strong>Google Docs 风格的可视化 Markdown 审阅与全文上下文 AI 审改工作台 —— 一次安装，适配 6 大 AI Agent 平台。</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/MCP-App%20%2B%20Local%20Web-purple.svg" alt="Dual-Mode MCP App + Local Web" />
  <a href="README.md"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

---

## 效果演示

![MD Reviser Demo](docs/assets/demo.gif)

> 在任意 Markdown 文档（支持 KaTeX 数学公式与 GFM 表格）中直接划词批注，一键发给**单个全文上下文 AI 子 Agent**统一分析，在侧边栏直观审阅红绿 Diff，点击 **接受 / 拒绝 / 继续追问** 即可精准回写，全程零污染原始 `.md` 文件。

---

## 为什么选择 MD Reviser？

用 AI 修改长篇 Markdown（学术论文、技术设计文档、RFC 或专栏文章）通常有两个痛点：
1. **逐段修改割裂上下文**：只贴单段给 AI，容易导致跨章节术语、公式符号和叙事逻辑不一致。
2. **整篇重写难以把控**：让 AI 直接覆写全文，既难看清改了哪里，也无法逐条挑选接受或追问。

**MD Reviser** 一次解决这两个问题：
- **类 Google Docs 可视化审阅面板**：在渲染后的正文（完整支持 KaTeX `$$...$$` / `$...$` 公式与表格）中直接划词批注，一键点击 **✨ 发给 AI 审改**。
- **单 Subagent 全文通读**：始终派发同一个 `md-reviser` 子 Agent 通读整篇文档再输出统一修改提案，自动发现跨章节符号不一致（如 $\tau_{\text{gate}}$ 与 $\lambda$），并严格执行零编造护栏（缺失数据自动标记 **需确认/待补充**）。
- **行内红绿 Diff 与逐条控制**：每条批注卡片都附带 AI 修改说明与逐词/逐字红绿 Diff，支持 **✓ 接受修改**（精准写入 `.md`）、**✕ 拒绝**、**💬 继续追问**。
- **纯净 Sidecar 存储**：批注、追问记录和修改提案独立保存在 `<docDir>/.md-reviews/<filename>.review.json`，不向你的 `.md` 正文插入任何脏标记。
- **中英双语界面**：自动跟随浏览器语言，支持顶栏一键切换 `EN / 中文`。

---

## 跨平台支持（6 大平台）

采用**双模架构（MCP App + 本地 Web 工作台）**，所有平台都能获得完全一致的可视化审阅体验：

| 平台 | 审阅面板运行模式 | `init` 一键自动配置内容 |
| :--- | :--- | :--- |
| **Antigravity** | 原生 MCP App（内嵌侧边栏 / 全屏视图） | 完整插件（`plugin.json` + MCP + Skill + Subagent） |
| **Claude Code** | 本地 Web 工作台（`127.0.0.1` + SSE 实时同步） | MCP（`~/.claude.json`）+ Skill + Subagent + `.claude-plugin/` |
| **Claude Desktop** | 本地 Web 工作台（`127.0.0.1` + SSE 实时同步） | MCP（`claude_desktop_config.json`） |
| **OpenAI Codex** | 本地 Web 工作台（`127.0.0.1` + SSE 实时同步） | MCP（`~/.codex/config.toml`）+ Skill |
| **WorkBuddy** | 本地 Web 工作台（`127.0.0.1` + SSE 实时同步） | MCP（`~/.workbuddy/mcp.json`）+ Skill + Subagent |
| **DeepSeek Harness (`dsh`)** | 本地 Web 工作台（`127.0.0.1` + SSE 实时同步） | MCP（`~/.dsh/mcp.json`）+ Skill + Subagent |

### 「发给 AI 审改」混合无缝触发
- **在 MCP App 宿主**（如 Antigravity）：点击 **✨ 发给 AI 审改** 直接向当前对话发送审改消息。
- **在本地 Web 工作台**（CLI / 桌面端宿主）：
  - 若 Agent 正在通过 `wait_for_review_submission` 等待，点击按钮会**直接唤醒 Agent** 开始审改。
  - 若当前无等待会话，会自动将简短审改指令**复制到剪贴板**，切回对话粘贴即可触发；AI 回填提案后，浏览器通过 **SSE 自动实时刷新**，无需手动 F5。

---

## 快速安装

### 方式一：一键安装脚本（推荐）

```bash
curl -fsSL https://raw.githubusercontent.com/ViviYE432/md-reviser/main/install.sh | bash
```

### 方式二：通过 `npx` 直接从 GitHub 运行

```bash
npx github:ViviYE432/md-reviser init
```

### 方式三：本地克隆安装

```bash
git clone https://github.com/ViviYE432/md-reviser.git
cd md-reviser
npm install
npm run build:ui
node bin/md-reviser.mjs init
```

### 常用 CLI 命令

```bash
# 查看 6 大平台的检测与安装状态
node bin/md-reviser.mjs status

# 非交互式安装指定平台
node bin/md-reviser.mjs init --platforms antigravity,claude-code,codex

# 直接从终端用本地 Web 审阅面板打开任意 Markdown 文件
node bin/md-reviser.mjs open examples/sample-paper.md
```

---

## 30 秒快速体验

仓库内置了一篇示例技术论文草稿 [`examples/sample-paper.md`](examples/sample-paper.md)：

1. 打开示例论文：在你的 AI 宿主里说「用 MD Reviser 打开 `examples/sample-paper.md`」，或直接运行 `node bin/md-reviser.mjs open examples/sample-paper.md`。
2. 在左侧正文划选 2–3 处文字添加批注（例如：润色摘要表达、检查第 3 节公式符号 $\lambda$ 与 $\tau_{\text{gate}}$ 是否一致、要求补充硬件延迟数据）。
3. 点击 **✨ 发给 AI 审改**，观察全文上下文 Agent 返回的统一修改提案、红绿 Diff 与「需确认/待补充」护栏提示。
4. 点击 **✓ 接受修改**，即可看到文档实时更新。

---

## 三种批注输入通道

1. **通道 A — 可视化审阅面板（推荐）**：原生 MCP App 或本地 Web 工作台，支持划词高亮、多轮追问与红绿 Diff。
2. **通道 B — 行内批注与对话列表**：支持 Markdown 行内注释（`<!-- @fix: ... -->`、`<!-- @revise: ... -->`、普通 HTML 注释、CriticMarkup `{>>...<<}`）或直接在对话中粘贴批注列表。
3. **通道 C — Google Docs *（可选扩展）***：仅当宿主已安装 Google Docs MCP 或插件时自动启用，无此依赖时零报错、无需额外配置。

---

## 开源协议

[MIT](LICENSE)
