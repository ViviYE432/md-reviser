import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const APP_URI = "ui://md-reviser/app.html";
export const APP_HTML_PATH =
  process.env.MD_REVISER_APP_HTML || path.join(__dirname, "dist", "app.html");
export const DATA_DIR =
  process.env.MD_REVISER_DATA_DIR || path.join(os.homedir(), ".md-reviser", "data");
const RECENT_FILE = path.join(DATA_DIR, "recent-files.json");
const PENDING_TRIGGER_FILE = path.join(DATA_DIR, "pending-trigger.json");

export const reviewEvents = new EventEmitter();
reviewEvents.setMaxListeners(50);

// Active MCP wait_for_review_submission listeners
const activeWaiters = new Set();

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function expandHome(p) {
  if (!p) return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

export function resolveDocPath(filePath) {
  const expanded = expandHome(String(filePath || "").trim());
  if (!expanded) throw new Error("filePath is required");
  return path.resolve(expanded);
}

export function getReviewPath(docPath) {
  const dir = path.dirname(docPath);
  const base = path.basename(docPath);
  return path.join(dir, ".md-reviews", `${base}.review.json`);
}

export function loadRecentFiles() {
  try {
    if (!fs.existsSync(RECENT_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(RECENT_FILE, "utf8"));
    return Array.isArray(parsed)
      ? parsed.filter((f) => typeof f === "string" && fs.existsSync(f))
      : [];
  } catch {
    return [];
  }
}

export function recordRecentFile(docPath) {
  try {
    ensureDir(DATA_DIR);
    const existing = loadRecentFiles().filter((f) => f !== docPath);
    const next = [docPath, ...existing].slice(0, 15);
    fs.writeFileSync(RECENT_FILE, JSON.stringify(next, null, 2), "utf8");
  } catch {
    // Non-fatal
  }
}

export function loadPendingTrigger() {
  try {
    if (!fs.existsSync(PENDING_TRIGGER_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(PENDING_TRIGGER_FILE, "utf8"));
    if (parsed && typeof parsed.filePath === "string" && fs.existsSync(parsed.filePath)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function savePendingTrigger(payload) {
  try {
    ensureDir(DATA_DIR);
    const tmp = `${PENDING_TRIGGER_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmp, PENDING_TRIGGER_FILE);
  } catch {
    // Non-fatal
  }
}

export function clearPendingTrigger(docPath = "") {
  try {
    if (!fs.existsSync(PENDING_TRIGGER_FILE)) return;
    if (docPath) {
      const existing = loadPendingTrigger();
      if (existing && existing.filePath !== docPath) return;
    }
    fs.unlinkSync(PENDING_TRIGGER_FILE);
  } catch {
    // Non-fatal
  }
}

export function resolveTargetDocPath(filePath = "") {
  const raw = String(filePath || "").trim();
  if (raw) {
    return { docPath: resolveDocPath(raw), resolvedFrom: "explicit", trigger: null };
  }
  const trigger = loadPendingTrigger();
  if (trigger?.filePath) {
    return { docPath: resolveDocPath(trigger.filePath), resolvedFrom: "pending_trigger", trigger };
  }
  const recent = loadRecentFiles();
  if (recent.length > 0) {
    return { docPath: resolveDocPath(recent[0]), resolvedFrom: "recent", trigger: null };
  }
  throw new Error(
    "No filePath provided and no recently reviewed Markdown document found. Please specify a filePath or click 'Send to AI' in the review panel first."
  );
}

export function loadReview(docPath) {
  const reviewPath = getReviewPath(docPath);
  if (!fs.existsSync(reviewPath)) {
    return {
      version: 1,
      filePath: docPath,
      updatedAt: new Date().toISOString(),
      comments: [],
    };
  }
  const raw = JSON.parse(fs.readFileSync(reviewPath, "utf8"));
  if (!Array.isArray(raw.comments)) raw.comments = [];
  raw.filePath = docPath;
  return raw;
}

export function saveReview(docPath, review, reason = "update") {
  const reviewPath = getReviewPath(docPath);
  ensureDir(path.dirname(reviewPath));
  review.version = 1;
  review.filePath = docPath;
  review.updatedAt = new Date().toISOString();
  const tmpPath = `${reviewPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(review, null, 2), "utf8");
  fs.renameSync(tmpPath, reviewPath);
  reviewEvents.emit("doc_changed", { filePath: docPath, reason, review });
  return review;
}

export function listMarkdownFiles(dirPath, maxDepth = 3, maxFiles = 60) {
  const root = dirPath ? resolveDocPath(dirPath) : process.cwd();
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { root, files: [] };
  }
  const results = [];
  const ignoreDirs = new Set([
    ".git",
    "node_modules",
    ".md-reviews",
    ".venv",
    "venv",
    "__pycache__",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "target",
  ]);

  function walk(current, depth) {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.name.startsWith(".") && entry.name !== ".") continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name)) walk(full, depth + 1);
      } else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) {
        let stat;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        const reviewExists = fs.existsSync(getReviewPath(full));
        let openCount = 0;
        if (reviewExists) {
          try {
            const rev = loadReview(full);
            openCount = rev.comments.filter(
              (c) => c.status !== "resolved" && c.status !== "rejected"
            ).length;
          } catch {
            // ignore corrupt sidecar in listing
          }
        }
        results.push({
          path: full,
          name: entry.name,
          relPath: path.relative(root, full),
          mtimeMs: stat.mtimeMs,
          openComments: openCount,
        });
      }
    }
  }

  walk(root, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { root, files: results };
}

export function applyReplacement(
  markdown,
  originalText,
  proposedText,
  contextBefore = "",
  contextAfter = ""
) {
  if (!originalText) {
    throw new Error("Proposal has empty originalText");
  }

  const usesCRLF = markdown.includes("\r\n");
  const normDoc = usesCRLF ? markdown.replace(/\r\n/g, "\n") : markdown;
  const normOrig = originalText.replace(/\r\n/g, "\n");
  const normProp = proposedText.replace(/\r\n/g, "\n");

  const indices = [];
  let start = 0;
  while (true) {
    const idx = normDoc.indexOf(normOrig, start);
    if (idx === -1) break;
    indices.push(idx);
    start = idx + 1;
  }

  if (indices.length === 0) {
    throw new Error(
      "Could not find exact originalText in the Markdown file. The document may have changed since this proposal was generated."
    );
  }

  let targetIdx = indices[0];
  if (indices.length > 1 && (contextBefore || contextAfter)) {
    let bestScore = -1;
    for (const idx of indices) {
      let score = 0;
      if (contextBefore) {
        const beforeSlice = normDoc.slice(
          Math.max(0, idx - contextBefore.length - 40),
          idx
        );
        if (beforeSlice.includes(contextBefore.slice(-20))) score += 2;
      }
      if (contextAfter) {
        const afterSlice = normDoc.slice(
          idx + normOrig.length,
          idx + normOrig.length + contextAfter.length + 40
        );
        if (afterSlice.includes(contextAfter.slice(0, 20))) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        targetIdx = idx;
      }
    }
  }

  const updated =
    normDoc.slice(0, targetIdx) +
    normProp +
    normDoc.slice(targetIdx + normOrig.length);

  return usesCRLF ? updated.replace(/\n/g, "\r\n") : updated;
}

export function hasActiveWaiter(filePath = "") {
  const target = filePath ? resolveDocPath(filePath) : "";
  for (const w of activeWaiters) {
    if (!w.filePath || !target || w.filePath === target) return true;
  }
  return false;
}

export function waitForReviewSubmission({ filePath = "", timeoutMs = 300000 } = {}) {
  const target = filePath ? resolveDocPath(filePath) : "";
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(pollTimer);
      activeWaiters.delete(waiter);
    };

    const waiter = {
      filePath: target,
      resolve: (payload) => {
        cleanup();
        resolve({ timedOut: false, ...payload });
      },
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve({ timedOut: true, filePath: target });
    }, timeoutMs);

    // Cross-process poll: detect triggers written by standalone `md-reviser open`
    const pollTimer = setInterval(() => {
      const trig = loadPendingTrigger();
      if (!trig || !trig.submittedAt) return;
      const trigMs = Date.parse(trig.submittedAt);
      if (Number.isNaN(trigMs) || trigMs < startedAt) return;
      if (target && trig.filePath !== target) return;
      try {
        const review = loadReview(trig.filePath);
        const pending = review.comments.filter((c) =>
          trig.commentId ? c.id === trig.commentId : c.status === "open" || c.status === "followup"
        );
        waiter.resolve({
          ...trig,
          pendingCount: pending.length,
          comments: pending,
        });
      } catch {
        // ignore transient read error
      }
    }, 800);

    activeWaiters.add(waiter);
  });
}

export function triggerReviewSubmission({ filePath, commentId = null, promptText = "" }) {
  const docPath = resolveDocPath(filePath);
  const review = loadReview(docPath);
  const pending = review.comments.filter((c) =>
    commentId ? c.id === commentId : c.status === "open" || c.status === "followup"
  );

  const submittedAt = new Date().toISOString();
  const payload = {
    filePath: docPath,
    commentId: commentId || null,
    promptText,
    pendingCount: pending.length,
    comments: pending,
    submittedAt,
  };

  // Persist lightweight cross-process trigger so bare `/md-revise` or another MCP process can discover it
  savePendingTrigger({
    filePath: docPath,
    commentId: commentId || null,
    pendingCount: pending.length,
    submittedAt,
  });
  recordRecentFile(docPath);

  let deliveredCount = 0;
  for (const w of [...activeWaiters]) {
    if (!w.filePath || w.filePath === docPath) {
      w.resolve(payload);
      deliveredCount++;
    }
  }

  reviewEvents.emit("review_submitted", payload);
  return {
    delivered: deliveredCount > 0,
    waiterCount: deliveredCount,
    ...payload,
  };
}

export function jsonResult(textSummary, structuredContent) {
  return {
    content: [{ type: "text", text: textSummary }],
    structuredContent,
  };
}

export function executeCoreTool(name, args = {}) {
  switch (name) {
    case "get_review_comments": {
      const { docPath, resolvedFrom, trigger } = resolveTargetDocPath(args.filePath);
      const review = loadReview(docPath);
      const filter = args.status || "all";
      const filtered = review.comments.filter((c) => {
        if (filter === "all") return true;
        if (filter === "pending") return c.status === "open" || c.status === "followup";
        return c.status === filter;
      });
      return jsonResult(
        JSON.stringify(
          {
            filePath: docPath,
            resolvedFrom,
            triggeredCommentId: trigger?.commentId || null,
            reviewPath: getReviewPath(docPath),
            total: review.comments.length,
            matched: filtered.length,
            comments: filtered,
          },
          null,
          2
        ),
        {
          filePath: docPath,
          resolvedFrom,
          triggeredCommentId: trigger?.commentId || null,
          comments: filtered,
        }
      );
    }

    case "submit_proposals": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const proposals = Array.isArray(args.proposals) ? args.proposals : [];
      const updatedIds = [];
      const missingIds = [];

      for (const p of proposals) {
        const comment = review.comments.find((c) => c.id === p.commentId);
        if (!comment) {
          missingIds.push(p.commentId);
          continue;
        }
        const now = new Date().toISOString();
        comment.proposal = {
          feedback: String(p.feedback || ""),
          originalText: String(p.originalText || ""),
          proposedText: String(p.proposedText || ""),
          needsConfirmation: Boolean(p.needsConfirmation),
          createdAt: now,
        };
        if (!Array.isArray(comment.thread)) comment.thread = [];
        comment.thread.push({
          id: `t_${crypto.randomBytes(4).toString("hex")}`,
          role: "assistant",
          text: String(p.feedback || ""),
          createdAt: now,
        });
        comment.status = "proposed";
        comment.updatedAt = now;
        updatedIds.push(p.commentId);
      }

      saveReview(docPath, review, "submit_proposals");
      recordRecentFile(docPath);
      clearPendingTrigger(docPath);
      return jsonResult(
        `Submitted ${updatedIds.length} proposal(s) for ${path.basename(docPath)}.` +
          (missingIds.length ? ` Missing comment IDs: ${missingIds.join(", ")}.` : ""),
        { filePath: docPath, updatedIds, missingIds, review }
      );
    }

    case "app_list_md_files": {
      const discovered = listMarkdownFiles(args.dirPath || process.cwd());
      return jsonResult("Listed Markdown files", {
        cwd: discovered.root,
        recentFiles: loadRecentFiles(),
        workspaceFiles: discovered.files,
      });
    }

    case "app_load_document": {
      const docPath = resolveDocPath(args.filePath);
      if (!fs.existsSync(docPath)) {
        return {
          isError: true,
          content: [{ type: "text", text: `File not found: ${docPath}` }],
        };
      }
      recordRecentFile(docPath);
      const markdown = fs.readFileSync(docPath, "utf8");
      const review = loadReview(docPath);
      return jsonResult("Loaded document", {
        filePath: docPath,
        fileName: path.basename(docPath),
        reviewPath: getReviewPath(docPath),
        markdown,
        review,
        hasActiveWaiter: hasActiveWaiter(docPath),
      });
    }

    case "app_add_comment": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const now = new Date().toISOString();
      const item = {
        id: `c_${crypto.randomBytes(4).toString("hex")}`,
        quote: String(args.quote || "").trim(),
        comment: String(args.comment || "").trim(),
        contextBefore: String(args.contextBefore || ""),
        contextAfter: String(args.contextAfter || ""),
        heading: String(args.heading || ""),
        status: "open",
        createdAt: now,
        updatedAt: now,
        thread: [],
        proposal: null,
      };
      review.comments.push(item);
      saveReview(docPath, review, "add_comment");
      return jsonResult("Added comment", { comment: item, review });
    }

    case "app_update_comment": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const item = review.comments.find((c) => c.id === args.commentId);
      if (!item) throw new Error(`Comment not found: ${args.commentId}`);
      item.comment = String(args.comment || "").trim();
      item.updatedAt = new Date().toISOString();
      saveReview(docPath, review, "update_comment");
      return jsonResult("Updated comment", { comment: item, review });
    }

    case "app_delete_comment": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      review.comments = review.comments.filter((c) => c.id !== args.commentId);
      saveReview(docPath, review, "delete_comment");
      return jsonResult("Deleted comment", { review });
    }

    case "app_add_followup": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const item = review.comments.find((c) => c.id === args.commentId);
      if (!item) throw new Error(`Comment not found: ${args.commentId}`);
      const now = new Date().toISOString();
      if (!Array.isArray(item.thread)) item.thread = [];
      item.thread.push({
        id: `t_${crypto.randomBytes(4).toString("hex")}`,
        role: "user",
        text: String(args.reply || "").trim(),
        createdAt: now,
      });
      item.status = "followup";
      item.updatedAt = now;
      saveReview(docPath, review, "add_followup");
      return jsonResult("Added follow-up", { comment: item, review });
    }

    case "app_accept_proposal": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const item = review.comments.find((c) => c.id === args.commentId);
      if (!item) throw new Error(`Comment not found: ${args.commentId}`);
      if (!item.proposal) throw new Error("No proposal to accept on this comment");

      const currentMd = fs.readFileSync(docPath, "utf8");
      const updatedMd = applyReplacement(
        currentMd,
        item.proposal.originalText,
        item.proposal.proposedText,
        item.contextBefore,
        item.contextAfter
      );

      const tmpMd = `${docPath}.md-reviser.${process.pid}.tmp`;
      fs.writeFileSync(tmpMd, updatedMd, "utf8");
      fs.renameSync(tmpMd, docPath);

      const now = new Date().toISOString();
      item.status = "resolved";
      item.resolvedAt = now;
      item.updatedAt = now;
      item.resolution = "accepted";
      saveReview(docPath, review, "accept_proposal");

      return jsonResult("Accepted proposal and updated Markdown file", {
        filePath: docPath,
        markdown: updatedMd,
        review,
      });
    }

    case "app_reject_proposal": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const item = review.comments.find((c) => c.id === args.commentId);
      if (!item) throw new Error(`Comment not found: ${args.commentId}`);
      item.status = "rejected";
      item.resolution = "rejected";
      item.updatedAt = new Date().toISOString();
      saveReview(docPath, review, "reject_proposal");
      return jsonResult("Rejected proposal", { review });
    }

    case "app_reopen_comment": {
      const docPath = resolveDocPath(args.filePath);
      const review = loadReview(docPath);
      const item = review.comments.find((c) => c.id === args.commentId);
      if (!item) throw new Error(`Comment not found: ${args.commentId}`);
      item.status = "open";
      item.updatedAt = new Date().toISOString();
      saveReview(docPath, review, "reopen_comment");
      return jsonResult("Reopened comment", { review });
    }

    default:
      return null;
  }
}
