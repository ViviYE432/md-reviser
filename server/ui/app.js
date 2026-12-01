import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { marked } from "marked";
import katex from "katex";
import { diffChars, diffWordsWithSpace } from "diff";
import { detectLang, saveLang, t } from "./i18n.js";

const urlParams = new URLSearchParams(window.location.search);
const IS_WEB_MODE =
  urlParams.get("mode") === "web" || window.parent === window;

const app = IS_WEB_MODE ? null : new App({ name: "MD Reviser", version: "1.0.0" }, {});
let eventSource = null;

const state = {
  lang: detectLang(),
  isWebMode: IS_WEB_MODE,
  sseConnected: false,
  mode: "loading", // 'loading' | 'picker' | 'document'
  filePath: "",
  fileName: "",
  markdown: "",
  review: { comments: [] },
  recentFiles: [],
  workspaceFiles: [],
  cwd: "",
  filter: "all", // 'all' | 'pending' | 'proposed' | 'resolved'
  activeCommentId: null,
  draftSelection: null,
  editingCommentId: null,
  followupOpenId: null,
  busy: false,
  toastTimer: null,
  toastText: "",
  copyModalPrompt: "",
  copyModalCopied: false,
  canMessage: false,
  scrollMemory: {},
};

function tr(key, vars) {
  return t(state.lang, key, vars);
}

function toggleLang() {
  state.lang = state.lang === "en" ? "zh" : "en";
  saveLang(state.lang);
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  render();
}

function showToast(msg) {
  state.toastText = msg;
  renderToast();
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toastText = "";
    renderToast();
  }, 3400);
}

function renderToast() {
  let el = document.getElementById("md-toast");
  if (!state.toastText) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement("div");
    el.id = "md-toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = state.toastText;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdownWithMath(md) {
  const mathBlocks = [];
  const protect = (html) => {
    const idx = mathBlocks.length;
    mathBlocks.push(html);
    return `@@MATH_BLOCK_${idx}@@`;
  };

  const codeBlocks = [];
  let text = md.replace(/```[\s\S]*?```/g, (m) => {
    const idx = codeBlocks.length;
    codeBlocks.push(m);
    return `@@CODE_BLOCK_${idx}@@`;
  });

  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => {
    try {
      const rendered = katex.renderToString(expr.trim(), {
        displayMode: true,
        throwOnError: false,
      });
      return protect(`<div class="math-display">${rendered}</div>`);
    } catch {
      return `$$${expr}$$`;
    }
  });

  text = text.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (full, pre, expr) => {
    if (/^\s|\s$/.test(expr)) return full;
    try {
      const rendered = katex.renderToString(expr.trim(), {
        displayMode: false,
        throwOnError: false,
      });
      return `${pre}${protect(rendered)}`;
    } catch {
      return full;
    }
  });

  text = text.replace(/@@CODE_BLOCK_(\d+)@@/g, (_, i) => codeBlocks[Number(i)]);

  let html = marked.parse(text, { gfm: true, breaks: false });
  html = html.replace(/@@MATH_BLOCK_(\d+)@@/g, (_, i) => mathBlocks[Number(i)]);
  return html;
}

function renderDiffHtml(orig, prop) {
  const hasCJK = /[\u4e00-\u9fff]/.test(orig + prop);
  const parts = hasCJK ? diffChars(orig, prop) : diffWordsWithSpace(orig, prop);
  return parts
    .map((part) => {
      const safe = escapeHtml(part.value);
      if (part.added) return `<span class="diff-ins">${safe}</span>`;
      if (part.removed) return `<span class="diff-del">${safe}</span>`;
      return `<span>${safe}</span>`;
    })
    .join("");
}

const BLOCK_TAGS = new Set([
  "P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6",
  "BLOCKQUOTE", "PRE", "TR", "TD", "TH", "HR", "BR",
]);

function getNearestBlock(node, root) {
  let el = node.parentElement;
  while (el && el !== root) {
    if (BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return root;
}

function buildTextIndex(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const chars = [];
  let prevBlock = null;
  let node;
  while ((node = walker.nextNode())) {
    const val = node.nodeValue;
    if (!val) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest(".katex-mathml, script, style")) continue;
    const katexEl = parent.closest(".katex");
    const block = getNearestBlock(node, container);
    if (prevBlock && block !== prevBlock && chars.length > 0 && chars[chars.length - 1].ch !== " ") {
      chars.push({ ch: " ", node: null, offset: -1, katexEl: null });
    }
    prevBlock = block;
    for (let i = 0; i < val.length; i++) {
      chars.push({ ch: val[i], node, offset: i, katexEl });
    }
  }

  let normStr = "";
  const normMap = [];
  let inSpace = false;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i].ch;
    if (/\s/.test(c)) {
      if (!inSpace && normStr.length > 0) {
        normStr += " ";
        normMap.push(i);
        inSpace = true;
      }
    } else {
      normStr += c;
      normMap.push(i);
      inSpace = false;
    }
  }

  let compactStr = "";
  const compactMap = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i].ch;
    if (!/\s/.test(c)) {
      compactStr += c;
      compactMap.push(i);
    }
  }

  return { chars, normStr, normMap, compactStr, compactMap };
}

function normalizeSpace(str) {
  return String(str || "").replace(/\s+/g, " ").trim();
}

function stripSpace(str) {
  return String(str || "").replace(/\s+/g, "");
}

function scoreOccurrence(haystack, idx, len, ctxBefore, ctxAfter) {
  let score = 0;
  if (ctxBefore) {
    const tail = ctxBefore.slice(-24);
    const beforeSlice = haystack.slice(Math.max(0, idx - tail.length - 20), idx);
    if (tail && beforeSlice.includes(tail)) score += 3;
    else if (tail.length >= 8 && beforeSlice.includes(tail.slice(-8))) score += 1;
  }
  if (ctxAfter) {
    const head = ctxAfter.slice(0, 24);
    const afterSlice = haystack.slice(idx + len, idx + len + head.length + 20);
    if (head && afterSlice.includes(head)) score += 3;
    else if (head.length >= 8 && afterSlice.includes(head.slice(0, 8))) score += 1;
  }
  return score;
}

function findBestMatchInIndex(index, quote, contextBefore, contextAfter) {
  const normQuote = normalizeSpace(quote);
  if (!normQuote) return null;

  const normHits = [];
  let pos = 0;
  while (true) {
    const idx = index.normStr.indexOf(normQuote, pos);
    if (idx === -1) break;
    normHits.push(idx);
    pos = idx + 1;
  }
  if (normHits.length > 0) {
    const normBefore = normalizeSpace(contextBefore);
    const normAfter = normalizeSpace(contextAfter);
    let bestIdx = normHits[0];
    if (normHits.length > 1 && (normBefore || normAfter)) {
      let bestScore = -1;
      for (const idx of normHits) {
        const s = scoreOccurrence(index.normStr, idx, normQuote.length, normBefore, normAfter);
        if (s > bestScore) {
          bestScore = s;
          bestIdx = idx;
        }
      }
    }
    return {
      rawStart: index.normMap[bestIdx],
      rawEnd: index.normMap[bestIdx + normQuote.length - 1],
    };
  }

  const compactQuote = stripSpace(quote);
  if (compactQuote.length >= 2) {
    const compactHits = [];
    pos = 0;
    while (true) {
      const idx = index.compactStr.indexOf(compactQuote, pos);
      if (idx === -1) break;
      compactHits.push(idx);
      pos = idx + 1;
    }
    if (compactHits.length > 0) {
      const cBefore = stripSpace(contextBefore);
      const cAfter = stripSpace(contextAfter);
      let bestIdx = compactHits[0];
      if (compactHits.length > 1 && (cBefore || cAfter)) {
        let bestScore = -1;
        for (const idx of compactHits) {
          const s = scoreOccurrence(index.compactStr, idx, compactQuote.length, cBefore, cAfter);
          if (s > bestScore) {
            bestScore = s;
            bestIdx = idx;
          }
        }
      }
      return {
        rawStart: index.compactMap[bestIdx],
        rawEnd: index.compactMap[bestIdx + compactQuote.length - 1],
      };
    }
  }

  return null;
}

function wrapMatchInDom(index, match, commentId, status, isActive) {
  const slices = [];
  const katexEls = new Set();
  let currentNode = null;
  let sliceStart = 0;
  let sliceEnd = 0;

  for (let i = match.rawStart; i <= match.rawEnd; i++) {
    const entry = index.chars[i];
    if (!entry || !entry.node) continue;
    if (entry.katexEl) {
      katexEls.add(entry.katexEl);
      continue;
    }
    if (entry.node === currentNode) {
      sliceEnd = entry.offset + 1;
    } else {
      if (currentNode) {
        slices.push({ node: currentNode, start: sliceStart, end: sliceEnd });
      }
      currentNode = entry.node;
      sliceStart = entry.offset;
      sliceEnd = entry.offset + 1;
    }
  }
  if (currentNode) {
    slices.push({ node: currentNode, start: sliceStart, end: sliceEnd });
  }

  for (const kEl of katexEls) {
    kEl.classList.add("rev-hl-math", `status-${status}`);
    if (isActive) kEl.classList.add("active");
    kEl.dataset.commentId = commentId;
  }

  for (const slice of slices) {
    const { node, start, end } = slice;
    if (!node.parentNode || start >= end) continue;
    try {
      if (end < node.nodeValue.length) {
        node.splitText(end);
      }
      const targetNode = start > 0 ? node.splitText(start) : node;
      const mark = document.createElement("mark");
      mark.className = `rev-hl status-${status}${isActive ? " active" : ""}`;
      mark.dataset.commentId = commentId;
      targetNode.parentNode.insertBefore(mark, targetNode);
      mark.appendChild(targetNode);
    } catch {
      // Ignore unexpected DOM edge cases
    }
  }
}

function applyHighlightsToDom(container, comments, draftSelection = null) {
  const items = [];
  for (const c of comments) {
    if (!c.quote || !c.quote.trim()) continue;
    const isResolvedOrRejected = c.status === "resolved" || c.status === "rejected";
    if (isResolvedOrRejected && state.activeCommentId !== c.id) continue;
    items.push({
      id: c.id,
      quote: c.quote,
      contextBefore: c.contextBefore || "",
      contextAfter: c.contextAfter || "",
      status: c.status || "open",
      isActive: state.activeCommentId === c.id,
    });
  }

  if (draftSelection && draftSelection.quote && draftSelection.quote.trim()) {
    items.push({
      id: "__draft__",
      quote: draftSelection.quote,
      contextBefore: draftSelection.contextBefore || "",
      contextAfter: draftSelection.contextAfter || "",
      status: "draft",
      isActive: true,
    });
  }

  if (!items.length) return;

  for (const item of items) {
    const index = buildTextIndex(container);
    const match = findBestMatchInIndex(index, item.quote, item.contextBefore, item.contextAfter);
    if (match) {
      wrapMatchInDom(index, match, item.id, item.status, item.isActive);
    }
  }
}

function captureScroll() {
  if (!state.filePath) return;
  const docPane = document.getElementById("doc-pane");
  const sidebarList = document.getElementById("sidebar-list");
  if (docPane || sidebarList) {
    const prev = state.scrollMemory[state.filePath] || { docTop: 0, sidebarTop: 0 };
    state.scrollMemory[state.filePath] = {
      docTop: docPane ? docPane.scrollTop : prev.docTop,
      sidebarTop: sidebarList ? sidebarList.scrollTop : prev.sidebarTop,
    };
  }
}

function restoreScroll() {
  if (!state.filePath) return;
  const saved = state.scrollMemory[state.filePath];
  if (!saved) return;
  const docPane = document.getElementById("doc-pane");
  const sidebarList = document.getElementById("sidebar-list");
  if (docPane) docPane.scrollTop = saved.docTop;
  if (sidebarList) sidebarList.scrollTop = saved.sidebarTop;
}

function setActiveComment(commentId) {
  state.activeCommentId = commentId;
  document.querySelectorAll(".comment-card").forEach((el) => {
    el.classList.toggle("active", el.dataset.cardId === commentId);
  });
  document.querySelectorAll("mark.rev-hl, .rev-hl-math").forEach((el) => {
    el.classList.toggle("active", el.dataset.commentId === commentId);
  });
}

function locateHighlightInDoc(commentId) {
  const target = document.querySelector(
    `mark.rev-hl[data-comment-id="${commentId}"], .rev-hl-math[data-comment-id="${commentId}"]`
  );
  if (!target) {
    showToast(tr("toastNotFoundHighlight"));
    return;
  }
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  const allMarks = document.querySelectorAll(
    `mark.rev-hl[data-comment-id="${commentId}"], .rev-hl-math[data-comment-id="${commentId}"]`
  );
  allMarks.forEach((el) => {
    el.classList.remove("hl-flash");
    void el.offsetWidth;
    el.classList.add("hl-flash");
  });
}

async function callServer(name, args) {
  if (state.isWebMode) {
    const res = await fetch("/api/tool", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, args }),
    });
    const data = await res.json();
    if (!res.ok || data.isError) {
      throw new Error(data.error || "Tool call failed");
    }
    return data.structuredContent || {};
  }

  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const errMsg = res.content?.[0]?.text || "Tool call failed";
    throw new Error(errMsg);
  }
  return res.structuredContent || {};
}

function connectSSE(filePath) {
  if (!state.isWebMode) return;
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  const qs = filePath ? `?filePath=${encodeURIComponent(filePath)}` : "";
  eventSource = new EventSource(`/api/events${qs}`);
  eventSource.addEventListener("connected", () => {
    state.sseConnected = true;
    const badge = document.getElementById("live-badge");
    if (badge) badge.classList.add("online");
  });
  eventSource.addEventListener("doc_changed", async (ev) => {
    try {
      const payload = JSON.parse(ev.data || "{}");
      if (state.mode !== "document" || !state.filePath) return;
      if (payload.filePath && payload.filePath !== state.filePath) return;
      // Avoid interrupting active typing
      if (state.draftSelection || state.editingCommentId || state.followupOpenId) return;
      await openDocument(state.filePath, { silent: true });
      if (payload.reason === "submit_proposals") {
        showToast(tr("toastSynced"));
      }
    } catch {
      // ignore
    }
  });
  eventSource.onerror = () => {
    state.sseConnected = false;
    const badge = document.getElementById("live-badge");
    if (badge) badge.classList.remove("online");
  };
}

async function openDocument(filePath, { silent = false } = {}) {
  captureScroll();
  const isSameFile = state.mode === "document" && state.filePath === filePath;
  if (!silent) {
    state.busy = true;
    if (isSameFile) {
      const refreshBtn = document.getElementById("btn-refresh");
      if (refreshBtn) refreshBtn.disabled = true;
    } else {
      render();
    }
  }
  try {
    const data = await callServer("app_load_document", { filePath });
    const switched = state.filePath !== data.filePath;
    state.mode = "document";
    state.filePath = data.filePath;
    state.fileName = data.fileName;
    state.markdown = data.markdown || "";
    state.review = data.review || { comments: [] };
    if (switched) {
      state.draftSelection = null;
      state.editingCommentId = null;
      state.followupOpenId = null;
      state.activeCommentId = null;
      if (state.isWebMode) {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set("file", data.filePath);
        window.history.replaceState({}, "", nextUrl.toString());
        connectSSE(data.filePath);
      }
    }
  } catch (err) {
    if (!silent) showToast(tr("toastOpenFailed", { msg: err.message }));
  } finally {
    state.busy = false;
    render();
  }
}

async function openPicker(dirPath) {
  captureScroll();
  state.busy = true;
  render();
  try {
    const data = await callServer("app_list_md_files", dirPath ? { dirPath } : {});
    state.mode = "picker";
    state.cwd = data.cwd || "";
    state.recentFiles = data.recentFiles || [];
    state.workspaceFiles = data.workspaceFiles || [];
  } catch (err) {
    showToast(tr("toastListFailed", { msg: err.message }));
  } finally {
    state.busy = false;
    render();
  }
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback (e.g. lost user gesture or webview policy)
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function openCopyModal(promptText) {
  state.copyModalPrompt = promptText;
  state.copyModalCopied = false;
  renderCopyModal();
}

function closeCopyModal() {
  state.copyModalPrompt = "";
  state.copyModalCopied = false;
  renderCopyModal();
}

function renderCopyModal() {
  let overlay = document.getElementById("md-copy-modal");
  if (!state.copyModalPrompt) {
    if (overlay) overlay.remove();
    return;
  }
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "md-copy-modal";
    overlay.className = "modal-backdrop";
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true">
      <div class="modal-title">${escapeHtml(tr("copyModalTitle"))}</div>
      <div class="modal-hint">${escapeHtml(tr("copyModalHint"))}</div>
      <textarea id="modal-prompt-text" rows="4" readonly>${escapeHtml(state.copyModalPrompt)}</textarea>
      <div class="card-actions" style="justify-content:flex-end;">
        <button id="btn-modal-close" class="btn btn-sm">${escapeHtml(tr("closeBtn"))}</button>
        <button id="btn-modal-copy" class="btn btn-primary btn-sm">${escapeHtml(state.copyModalCopied ? tr("copiedBtn") : tr("copyBtn"))}</button>
      </div>
    </div>
  `;
  overlay.querySelector("#btn-modal-close")?.addEventListener("click", closeCopyModal);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeCopyModal();
  });
  overlay.querySelector("#btn-modal-copy")?.addEventListener("click", async () => {
    const ok = await copyToClipboard(state.copyModalPrompt);
    if (ok) {
      state.copyModalCopied = true;
      renderCopyModal();
      showToast(tr("toastCopiedPrompt"));
    } else {
      const ta = overlay.querySelector("#modal-prompt-text");
      ta?.focus();
      ta?.select();
    }
  });
}

async function sendPendingToAI(specificCommentId = null) {
  const pending = (state.review.comments || []).filter((c) =>
    specificCommentId
      ? c.id === specificCommentId
      : c.status === "open" || c.status === "followup"
  );
  if (!pending.length) {
    showToast(tr("toastNoPending"));
    return;
  }

  const promptText = specificCommentId
    ? tr("promptSingle", { id: specificCommentId, file: state.filePath })
    : tr("promptBatch", { count: pending.length, file: state.filePath });

  if (state.isWebMode) {
    try {
      const res = await fetch("/api/trigger-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: state.filePath,
          commentId: specificCommentId,
          promptText,
        }),
      });
      const data = await res.json();
      if (data.delivered) {
        showToast(tr("toastSentWaiter", { count: pending.length }));
        return;
      }
      const copied = await copyToClipboard(promptText);
      if (copied) {
        showToast(tr("toastCopiedPrompt"));
      } else {
        showToast(tr("toastFallbackHint"));
        openCopyModal(promptText);
      }
    } catch (err) {
      showToast(tr("toastSendFailed", { msg: err.message }));
      openCopyModal(promptText);
    }
    return;
  }

  if (!state.canMessage) {
    const copied = await copyToClipboard(promptText);
    if (copied) {
      showToast(tr("toastCopiedPrompt"));
    } else {
      showToast(tr("toastFallbackHint"));
      openCopyModal(promptText);
    }
    return;
  }

  try {
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: promptText }],
    });
    showToast(tr("toastSentMcp", { count: pending.length }));
  } catch (err) {
    showToast(tr("toastSendFailed", { msg: err.message }));
  }
}

function statusMeta(status) {
  switch (status) {
    case "proposed":
      return { label: tr("statusProposed"), cls: "badge-proposed" };
    case "followup":
      return { label: tr("statusFollowup"), cls: "badge-followup" };
    case "resolved":
      return { label: tr("statusResolved"), cls: "badge-resolved" };
    case "rejected":
      return { label: tr("statusRejected"), cls: "badge-rejected" };
    default:
      return { label: tr("statusOpen"), cls: "badge-open" };
  }
}

function renderLangButton() {
  return `<button id="btn-lang" class="btn btn-sm lang-btn" title="Switch language">${
    state.lang === "en" ? "中文" : "EN"
  }</button>`;
}

function renderPickerView(root) {
  root.innerHTML = `
    <div class="topbar">
      <div class="topbar-left">
        <span class="doc-title">${escapeHtml(tr("appTitle"))}</span>
      </div>
      <div class="topbar-actions">
        ${renderLangButton()}
      </div>
    </div>
    <div style="flex:1;overflow-y:auto;">
      <div class="picker-wrap">
        <div class="picker-card">
          <strong>${escapeHtml(tr("openDocTitle"))}</strong>
          <div style="font-size:12.5px;color:var(--fg-2);margin-top:4px;">
            ${escapeHtml(tr("openDocHint"))}
          </div>
          <div class="picker-row">
            <input id="manual-path-input" type="text" placeholder="/path/to/paper.md" />
            <button id="manual-open-btn" class="btn btn-primary">${escapeHtml(tr("openBtn"))}</button>
          </div>
        </div>
        ${
          state.recentFiles.length
            ? `<div class="picker-card">
                <strong>${escapeHtml(tr("recentTitle"))}</strong>
                <div class="file-list">
                  ${state.recentFiles
                    .map(
                      (fp) => `
                    <button class="file-item" data-open-path="${escapeHtml(fp)}">
                      <div>
                        <div style="font-weight:600;">${escapeHtml(fp.split(/[\\/]/).pop())}</div>
                        <div style="font-size:11.5px;color:var(--fg-3);">${escapeHtml(fp)}</div>
                      </div>
                      <span class="btn btn-sm">${escapeHtml(tr("openBtn"))}</span>
                    </button>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
        <div class="picker-card">
          <strong>${escapeHtml(tr("workspaceTitle"))}</strong>
          <div style="font-size:11.5px;color:var(--fg-3);margin-top:2px;">${escapeHtml(state.cwd)}</div>
          <div class="file-list">
            ${
              state.workspaceFiles.length
                ? state.workspaceFiles
                    .map(
                      (f) => `
                  <button class="file-item" data-open-path="${escapeHtml(f.path)}">
                    <div>
                      <div style="font-weight:600;">${escapeHtml(f.name)}</div>
                      <div style="font-size:11.5px;color:var(--fg-3);">${escapeHtml(f.relPath)}</div>
                    </div>
                    ${
                      f.openComments
                        ? `<span class="badge badge-open">${escapeHtml(tr("commentCountBadge", { count: f.openComments }))}</span>`
                        : `<span style="font-size:12px;color:var(--fg-3);">${escapeHtml(tr("openBtn"))}</span>`
                    }
                  </button>`
                    )
                    .join("")
                : `<div class="empty-hint">${escapeHtml(tr("noMdFound"))}</div>`
            }
          </div>
        </div>
      </div>
    </div>
  `;

  root.querySelector("#btn-lang")?.addEventListener("click", toggleLang);
  root.querySelector("#manual-open-btn")?.addEventListener("click", () => {
    const val = root.querySelector("#manual-path-input")?.value?.trim();
    if (val) openDocument(val);
  });
  root.querySelector("#manual-path-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.value.trim()) {
      openDocument(e.target.value.trim());
    }
  });
  root.querySelectorAll("[data-open-path]").forEach((btn) => {
    btn.addEventListener("click", () => openDocument(btn.dataset.openPath));
  });
}

function renderDocumentView(root) {
  captureScroll();
  const comments = state.review.comments || [];
  const pendingCount = comments.filter(
    (c) => c.status === "open" || c.status === "followup"
  ).length;
  const proposedCount = comments.filter((c) => c.status === "proposed").length;
  const resolvedCount = comments.filter((c) => c.status === "resolved").length;

  const filtered = comments.filter((c) => {
    if (state.filter === "all") return true;
    if (state.filter === "pending") return c.status === "open" || c.status === "followup";
    return c.status === state.filter;
  });

  root.innerHTML = `
    <div class="topbar">
      <div class="topbar-left">
        <button id="btn-switch-file" class="btn btn-sm" title="${escapeHtml(tr("switchFileTitle"))}">${escapeHtml(tr("switchFile"))}</button>
        <div style="min-width:0;">
          <div class="doc-title">${escapeHtml(state.fileName)}</div>
          <div class="doc-path" title="${escapeHtml(state.filePath)}">${escapeHtml(state.filePath)}</div>
        </div>
      </div>
      <div class="topbar-actions">
        ${
          state.isWebMode
            ? `<span id="live-badge" class="live-pill ${state.sseConnected ? "online" : ""}" title="${escapeHtml(tr("liveTitle"))}"><span class="live-dot"></span>${escapeHtml(tr("liveConnected"))}</span>`
            : ""
        }
        ${renderLangButton()}
        <button id="btn-refresh" class="btn btn-sm" ${state.busy ? "disabled" : ""}>${escapeHtml(tr("refresh"))}</button>
        <button id="btn-send-ai" class="btn btn-primary btn-sm" ${
          pendingCount === 0 ? "disabled" : ""
        }>
          ${escapeHtml(pendingCount ? tr("sendToAICount", { count: pendingCount }) : tr("sendToAI"))}
        </button>
      </div>
    </div>

    <div class="workspace">
      <div class="doc-pane" id="doc-pane">
        <div class="doc-paper" id="doc-paper"></div>
      </div>

      <aside class="sidebar">
        <div class="sidebar-head">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <strong style="font-size:13px;">${escapeHtml(tr("sidebarTitle", { count: comments.length }))}</strong>
            <span style="font-size:11.5px;color:var(--fg-3);">${escapeHtml(tr("selectHint"))}</span>
          </div>
          <div class="filter-tabs">
            <button class="tab-btn ${state.filter === "all" ? "active" : ""}" data-filter="all">${escapeHtml(tr("tabAll", { count: comments.length }))}</button>
            <button class="tab-btn ${state.filter === "pending" ? "active" : ""}" data-filter="pending">${escapeHtml(tr("tabPending", { count: pendingCount }))}</button>
            <button class="tab-btn ${state.filter === "proposed" ? "active" : ""}" data-filter="proposed">${escapeHtml(tr("tabProposed", { count: proposedCount }))}</button>
            <button class="tab-btn ${state.filter === "resolved" ? "active" : ""}" data-filter="resolved">${escapeHtml(tr("tabResolved", { count: resolvedCount }))}</button>
          </div>
        </div>

        <div class="sidebar-list" id="sidebar-list">
          ${
            state.draftSelection
              ? `
            <div class="composer">
              <div style="font-size:12px;font-weight:600;margin-bottom:6px;">${escapeHtml(tr("newComment"))}</div>
              <div class="quote-box">${escapeHtml(state.draftSelection.quote)}</div>
              <textarea id="draft-comment-input" rows="3" placeholder="${escapeHtml(tr("draftPlaceholder"))}"></textarea>
              <div class="card-actions">
                <button id="btn-save-draft" class="btn btn-primary btn-sm">${escapeHtml(tr("saveComment"))}</button>
                <button id="btn-cancel-draft" class="btn btn-sm">${escapeHtml(tr("cancel"))}</button>
              </div>
            </div>`
              : ""
          }
          ${
            filtered.length
              ? filtered
                  .map((c) => {
                    const meta = statusMeta(c.status);
                    const isActive = state.activeCommentId === c.id;
                    const isEditing = state.editingCommentId === c.id;
                    const isFollowupOpen = state.followupOpenId === c.id;
                    return `
                  <div class="comment-card ${isActive ? "active" : ""}" data-card-id="${escapeHtml(c.id)}" data-status="${escapeHtml(c.status)}">
                    <div class="comment-header">
                      <span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>
                      <div style="display:flex;gap:4px;">
                        <button class="btn btn-sm btn-ghost" data-locate="${escapeHtml(c.id)}" title="${escapeHtml(tr("locateTitle"))}">${escapeHtml(tr("locate"))}</button>
                        ${
                          c.status !== "resolved" && c.status !== "rejected"
                            ? `<button class="btn btn-sm btn-ghost" data-edit="${escapeHtml(c.id)}" title="${escapeHtml(tr("editTitle"))}">${escapeHtml(tr("edit"))}</button>`
                            : ""
                        }
                        ${
                          c.status === "resolved" || c.status === "rejected"
                            ? `<button class="btn btn-sm" data-reopen="${escapeHtml(c.id)}">${escapeHtml(tr("reopen"))}</button>`
                            : ""
                        }
                        <button class="btn btn-sm btn-danger-ghost" data-delete="${escapeHtml(c.id)}" title="${escapeHtml(tr("deleteTitle"))}">${escapeHtml(tr("delete"))}</button>
                      </div>
                    </div>
                    <div class="quote-box clickable" data-locate="${escapeHtml(c.id)}" title="${escapeHtml(tr("locateTitle"))}">${escapeHtml(c.quote)}</div>
                    ${
                      isEditing
                        ? `<div style="margin-bottom:8px;">
                            <textarea rows="3" data-edit-input="${escapeHtml(c.id)}">${escapeHtml(c.comment)}</textarea>
                            <div class="card-actions">
                              <button class="btn btn-primary btn-sm" data-save-edit="${escapeHtml(c.id)}">${escapeHtml(tr("saveEdit"))}</button>
                              <button class="btn btn-sm" data-cancel-edit="${escapeHtml(c.id)}">${escapeHtml(tr("cancel"))}</button>
                            </div>
                          </div>`
                        : `<div class="comment-body">${escapeHtml(c.comment)}</div>`
                    }

                    ${
                      c.thread && c.thread.length
                        ? `<div class="thread-list">
                            ${c.thread
                              .map(
                                (tItem) => `
                              <div class="thread-msg ${tItem.role}">
                                <div class="thread-role">${escapeHtml(tItem.role === "assistant" ? tr("aiFeedback") : tr("yourFollowup"))}</div>
                                <div class="thread-text">${escapeHtml(tItem.text)}</div>
                              </div>`
                              )
                              .join("")}
                          </div>`
                        : ""
                    }

                    ${
                      c.proposal
                        ? `<div class="proposal-box">
                            <div class="proposal-label">
                              <span>${escapeHtml(tr("proposalDiff"))}</span>
                              ${
                                c.proposal.needsConfirmation
                                  ? `<span class="badge badge-open">${escapeHtml(tr("needsConfirmation"))}</span>`
                                  : ""
                              }
                            </div>
                            <div class="diff-view">${renderDiffHtml(
                              c.proposal.originalText || "",
                              c.proposal.proposedText || ""
                            )}</div>
                          </div>`
                        : ""
                    }

                    ${
                      c.status === "proposed" && c.proposal
                        ? `<div class="card-actions">
                            <button class="btn btn-success btn-sm" data-accept="${escapeHtml(c.id)}">${escapeHtml(tr("accept"))}</button>
                            <button class="btn btn-sm" data-reject="${escapeHtml(c.id)}">${escapeHtml(tr("reject"))}</button>
                            <button class="btn btn-sm" data-toggle-followup="${escapeHtml(c.id)}">${escapeHtml(tr("followup"))}</button>
                          </div>`
                        : c.status !== "resolved"
                        ? `<div class="card-actions">
                            <button class="btn btn-sm" data-toggle-followup="${escapeHtml(c.id)}">${escapeHtml(tr("addNote"))}</button>
                            ${
                              c.status === "followup"
                                ? `<button class="btn btn-primary btn-sm" data-send-one="${escapeHtml(c.id)}">${escapeHtml(tr("reRunAI"))}</button>`
                                : ""
                            }
                          </div>`
                        : ""
                    }

                    ${
                      isFollowupOpen
                        ? `<div style="margin-top:8px;">
                            <textarea rows="2" data-followup-input="${escapeHtml(c.id)}" placeholder="${escapeHtml(tr("followupPlaceholder"))}"></textarea>
                            <div class="card-actions">
                              <button class="btn btn-primary btn-sm" data-submit-followup="${escapeHtml(c.id)}">${escapeHtml(tr("saveAndSend"))}</button>
                              <button class="btn btn-sm" data-toggle-followup="${escapeHtml(c.id)}">${escapeHtml(tr("cancel"))}</button>
                            </div>
                          </div>`
                        : ""
                    }
                  </div>`;
                  })
                  .join("")
              : !state.draftSelection
              ? `<div class="empty-hint">${tr("emptyHint")}</div>`
              : ""
          }
        </div>
      </aside>
    </div>

    <div class="sel-popover" id="sel-popover">
      <button id="btn-pop-annotate">${escapeHtml(tr("popAnnotate"))}</button>
    </div>
  `;

  const paperEl = root.querySelector("#doc-paper");
  paperEl.innerHTML = renderMarkdownWithMath(state.markdown);
  applyHighlightsToDom(paperEl, comments, state.draftSelection);
  restoreScroll();

  const docPane = root.querySelector("#doc-pane");
  const sidebarList = root.querySelector("#sidebar-list");
  const popover = root.querySelector("#sel-popover");

  docPane.addEventListener("scroll", () => {
    popover.classList.remove("visible");
    if (state.filePath) {
      const prev = state.scrollMemory[state.filePath] || { docTop: 0, sidebarTop: 0 };
      state.scrollMemory[state.filePath] = { ...prev, docTop: docPane.scrollTop };
    }
  });

  sidebarList.addEventListener("scroll", () => {
    if (state.filePath) {
      const prev = state.scrollMemory[state.filePath] || { docTop: 0, sidebarTop: 0 };
      state.scrollMemory[state.filePath] = { ...prev, sidebarTop: sidebarList.scrollTop };
    }
  });

  paperEl.querySelectorAll("mark.rev-hl, .rev-hl-math").forEach((mark) => {
    mark.addEventListener("click", (e) => {
      e.stopPropagation();
      const cid = mark.dataset.commentId;
      if (!cid) return;
      if (cid === "__draft__") {
        document.getElementById("draft-comment-input")?.focus({ preventScroll: true });
        return;
      }
      setActiveComment(cid);
      const card = document.querySelector(`[data-card-id="${cid}"]`);
      card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });

  root.querySelectorAll(".comment-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("button, textarea, input, [data-locate]")) return;
      const cid = card.dataset.cardId;
      if (state.activeCommentId !== cid) {
        const status = card.dataset.status;
        if (status === "resolved" || status === "rejected") {
          state.activeCommentId = cid;
          render();
        } else {
          setActiveComment(cid);
        }
      }
    });
  });

  root.querySelectorAll("[data-locate]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const cid = el.dataset.locate;
      const card = el.closest(".comment-card");
      const status = card?.dataset.status;
      if (state.activeCommentId !== cid && (status === "resolved" || status === "rejected")) {
        state.activeCommentId = cid;
        render();
      } else {
        setActiveComment(cid);
      }
      locateHighlightInDoc(cid);
    });
  });

  let pendingSelectionData = null;

  docPane.addEventListener("mouseup", () => {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    if (!text || !paperEl.contains(sel.anchorNode)) {
      popover.classList.remove("visible");
      pendingSelectionData = null;
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();

    let contextBefore = "";
    let contextAfter = "";
    try {
      const preRange = document.createRange();
      preRange.selectNodeContents(paperEl);
      preRange.setEnd(range.startContainer, range.startOffset);
      contextBefore = preRange.toString().slice(-60);

      const postRange = document.createRange();
      postRange.selectNodeContents(paperEl);
      postRange.setStart(range.endContainer, range.endOffset);
      contextAfter = postRange.toString().slice(0, 60);
    } catch {
      const fullText = paperEl.innerText || "";
      const idx = fullText.indexOf(text);
      contextBefore = idx > 0 ? fullText.slice(Math.max(0, idx - 60), idx) : "";
      contextAfter = idx >= 0 ? fullText.slice(idx + text.length, idx + text.length + 60) : "";
    }

    pendingSelectionData = { quote: text, contextBefore, contextAfter, heading: "" };
    popover.style.left = `${Math.max(12, Math.min(window.innerWidth - 150, rect.left + rect.width / 2 - 60))}px`;
    popover.style.top = `${Math.max(54, rect.top - 40)}px`;
    popover.classList.add("visible");
  });

  root.querySelector("#btn-pop-annotate")?.addEventListener("click", () => {
    if (!pendingSelectionData) return;
    state.draftSelection = pendingSelectionData;
    popover.classList.remove("visible");
    window.getSelection()?.removeAllRanges();
    render();
    const newSidebar = document.getElementById("sidebar-list");
    if (newSidebar) {
      newSidebar.scrollTop = 0;
      if (state.filePath) {
        const prev = state.scrollMemory[state.filePath] || { docTop: 0, sidebarTop: 0 };
        state.scrollMemory[state.filePath] = { ...prev, sidebarTop: 0 };
      }
    }
    document.getElementById("draft-comment-input")?.focus({ preventScroll: true });
  });

  root.querySelector("#btn-lang")?.addEventListener("click", toggleLang);
  root.querySelector("#btn-switch-file")?.addEventListener("click", () => openPicker());
  root.querySelector("#btn-refresh")?.addEventListener("click", () => openDocument(state.filePath));
  root.querySelector("#btn-send-ai")?.addEventListener("click", () => sendPendingToAI());

  root.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      render();
    });
  });

  root.querySelector("#btn-save-draft")?.addEventListener("click", async () => {
    const text = root.querySelector("#draft-comment-input")?.value?.trim();
    if (!text) return showToast(tr("toastEnterComment"));
    try {
      const data = await callServer("app_add_comment", {
        filePath: state.filePath,
        quote: state.draftSelection.quote,
        comment: text,
        contextBefore: state.draftSelection.contextBefore,
        contextAfter: state.draftSelection.contextAfter,
      });
      state.review = data.review;
      state.activeCommentId = data.comment?.id || null;
      state.draftSelection = null;
      showToast(tr("toastSavedComment"));
      render();
    } catch (err) {
      showToast(tr("toastSaveFailed", { msg: err.message }));
    }
  });

  root.querySelector("#btn-cancel-draft")?.addEventListener("click", () => {
    state.draftSelection = null;
    render();
  });

  root.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cid = btn.dataset.edit;
      state.editingCommentId = state.editingCommentId === cid ? null : cid;
      state.activeCommentId = cid;
      render();
      if (state.editingCommentId) {
        document.querySelector(`[data-edit-input="${cid}"]`)?.focus({ preventScroll: true });
      }
    });
  });

  root.querySelectorAll("[data-cancel-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editingCommentId = null;
      render();
    });
  });

  root.querySelectorAll("[data-save-edit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.saveEdit;
      const input = root.querySelector(`[data-edit-input="${cid}"]`);
      const text = input?.value?.trim();
      if (!text) return showToast(tr("toastEmptyComment"));
      try {
        const data = await callServer("app_update_comment", {
          filePath: state.filePath,
          commentId: cid,
          comment: text,
        });
        state.review = data.review;
        state.editingCommentId = null;
        showToast(tr("toastUpdatedComment"));
        render();
      } catch (err) {
        showToast(tr("toastUpdateFailed", { msg: err.message }));
      }
    });
  });

  root.querySelectorAll("[data-accept]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.accept;
      try {
        const data = await callServer("app_accept_proposal", {
          filePath: state.filePath,
          commentId: cid,
        });
        state.markdown = data.markdown;
        state.review = data.review;
        showToast(tr("toastAccepted"));
        render();
      } catch (err) {
        showToast(tr("toastWriteFailed", { msg: err.message }));
      }
    });
  });

  root.querySelectorAll("[data-reject]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.reject;
      try {
        const data = await callServer("app_reject_proposal", {
          filePath: state.filePath,
          commentId: cid,
        });
        state.review = data.review;
        showToast(tr("toastRejected"));
        render();
      } catch (err) {
        showToast(tr("toastOpFailed", { msg: err.message }));
      }
    });
  });

  root.querySelectorAll("[data-reopen]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.reopen;
      try {
        const data = await callServer("app_reopen_comment", {
          filePath: state.filePath,
          commentId: cid,
        });
        state.review = data.review;
        render();
      } catch (err) {
        showToast(tr("toastReopenFailed", { msg: err.message }));
      }
    });
  });

  root.querySelectorAll("[data-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.delete;
      try {
        const data = await callServer("app_delete_comment", {
          filePath: state.filePath,
          commentId: cid,
        });
        state.review = data.review;
        if (state.activeCommentId === cid) state.activeCommentId = null;
        if (state.editingCommentId === cid) state.editingCommentId = null;
        showToast(tr("toastDeleted"));
        render();
      } catch (err) {
        showToast(tr("toastDeleteFailed", { msg: err.message }));
      }
    });
  });

  root.querySelectorAll("[data-toggle-followup]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cid = btn.dataset.toggleFollowup;
      state.followupOpenId = state.followupOpenId === cid ? null : cid;
      render();
      if (state.followupOpenId) {
        document.querySelector(`[data-followup-input="${cid}"]`)?.focus({ preventScroll: true });
      }
    });
  });

  root.querySelectorAll("[data-submit-followup]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.submitFollowup;
      const input = root.querySelector(`[data-followup-input="${cid}"]`);
      const reply = input?.value?.trim();
      if (!reply) return showToast(tr("toastEnterFollowup"));
      try {
        const data = await callServer("app_add_followup", {
          filePath: state.filePath,
          commentId: cid,
          reply,
        });
        state.review = data.review;
        state.followupOpenId = null;
        render();
        await sendPendingToAI(cid);
      } catch (err) {
        showToast(tr("toastSubmitFailed", { msg: err.message }));
      }
    });
  });

  root.querySelectorAll("[data-send-one]").forEach((btn) => {
    btn.addEventListener("click", () => sendPendingToAI(btn.dataset.sendOne));
  });
}

function render() {
  const root = document.getElementById("root");
  if (!root) return;
  if (state.mode === "loading") {
    root.innerHTML = `<div class="empty-hint" style="margin-top:60px;">${escapeHtml(tr("loading"))}</div>`;
    return;
  }
  if (state.mode === "picker") {
    renderPickerView(root);
    return;
  }
  renderDocumentView(root);
}

async function init() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  render();

  if (state.isWebMode) {
    const initialFile = urlParams.get("file");
    if (initialFile) {
      await openDocument(initialFile);
    } else {
      await openPicker();
      connectSSE("");
    }
    return;
  }

  app.ontoolinput = () => {
    if (state.mode === "loading") render();
  };

  app.ontoolresult = async (result) => {
    const data = result?.structuredContent || {};
    if (data.mode === "document" && data.filePath) {
      await openDocument(data.filePath);
    } else {
      state.mode = "picker";
      state.cwd = data.cwd || "";
      state.recentFiles = data.recentFiles || [];
      state.workspaceFiles = data.workspaceFiles || [];
      render();
    }
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };

  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const caps = app.getHostCapabilities() || {};
  state.canMessage = Boolean(caps.message);
}

init().catch((err) => {
  const root = document.getElementById("root");
  if (root) {
    root.innerHTML = `<div class="empty-hint">${escapeHtml(tr("initFailed", { msg: err.message }))}</div>`;
  }
});
