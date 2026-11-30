import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  APP_HTML_PATH,
  executeCoreTool,
  getReviewPath,
  hasActiveWaiter,
  resolveDocPath,
  reviewEvents,
  triggerReviewSubmission,
} from "./core.mjs";

const ALLOWED_WEB_TOOLS = new Set([
  "app_list_md_files",
  "app_load_document",
  "app_add_comment",
  "app_update_comment",
  "app_delete_comment",
  "app_add_followup",
  "app_accept_proposal",
  "app_reject_proposal",
  "app_reopen_comment",
  "get_review_comments",
  "submit_proposals",
]);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export function openInBrowser(url) {
  if (process.env.MD_REVISER_NO_OPEN === "1") return false;
  try {
    let cmd;
    let args;
    if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else if (process.platform === "win32") {
      cmd = "cmd";
      args = ["/c", "start", "", url];
    } else {
      cmd = "xdg-open";
      args = [url];
    }
    const child = spawn(cmd, args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

let sharedInstance = null;

export async function startWebServer({
  port = Number(process.env.MD_REVISER_PORT || 0),
  host = "127.0.0.1",
  onTrigger = null,
} = {}) {
  const sseClients = new Set();
  const fileWatchers = new Map(); // docPath -> { count, watchers: [], timer }

  function broadcastEvent(eventName, payload) {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      if (!client.filePath || !payload.filePath || client.filePath === payload.filePath) {
        try {
          client.res.write(data);
        } catch {
          sseClients.delete(client);
        }
      }
    }
  }

  function watchDocument(docPath) {
    if (!docPath) return;
    const existing = fileWatchers.get(docPath);
    if (existing) {
      existing.count++;
      return;
    }

    const entry = { count: 1, watchers: [], timer: null };
    const notifyExternal = (reason) => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        broadcastEvent("doc_changed", {
          filePath: docPath,
          reason,
          ts: Date.now(),
        });
      }, 150);
    };

    try {
      const docDir = path.dirname(docPath);
      const docBase = path.basename(docPath);
      if (fs.existsSync(docDir)) {
        const w1 = fs.watch(docDir, (_, fname) => {
          if (!fname || fname === docBase) notifyExternal("fs_doc");
        });
        w1.on("error", () => {});
        entry.watchers.push(w1);
      }

      const reviewPath = getReviewPath(docPath);
      const reviewDir = path.dirname(reviewPath);
      const reviewBase = path.basename(reviewPath);
      if (fs.existsSync(reviewDir)) {
        const w2 = fs.watch(reviewDir, (_, fname) => {
          if (!fname || fname === reviewBase) notifyExternal("fs_review");
        });
        w2.on("error", () => {});
        entry.watchers.push(w2);
      }
    } catch {
      // Non-fatal on platforms without fs.watch support
    }

    fileWatchers.set(docPath, entry);
  }

  function unwatchDocument(docPath) {
    if (!docPath) return;
    const existing = fileWatchers.get(docPath);
    if (!existing) return;
    existing.count--;
    if (existing.count <= 0) {
      clearTimeout(existing.timer);
      for (const w of existing.watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      fileWatchers.delete(docPath);
    }
  }

  const onDocChanged = (payload) => {
    broadcastEvent("doc_changed", {
      filePath: payload.filePath,
      reason: payload.reason,
      ts: Date.now(),
    });
  };
  reviewEvents.on("doc_changed", onDocChanged);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || host}`);

    try {
      if (req.method === "GET" && (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html")) {
        if (!fs.existsSync(APP_HTML_PATH)) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`UI bundle not found at ${APP_HTML_PATH}. Run: npm run build:ui`);
          return;
        }
        const html = fs.readFileSync(APP_HTML_PATH, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(html);
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/health") {
        const addr = server.address();
        sendJson(res, 200, {
          ok: true,
          mode: "web",
          version: "1.0.0",
          port: typeof addr === "object" && addr ? addr.port : port,
        });
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/events") {
        const rawFile = reqUrl.searchParams.get("filePath") || "";
        const docPath = rawFile ? resolveDocPath(rawFile) : "";

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(
          `event: connected\ndata: ${JSON.stringify({
            filePath: docPath,
            hasActiveWaiter: hasActiveWaiter(docPath),
          })}\n\n`
        );

        const client = { res, filePath: docPath };
        sseClients.add(client);
        if (docPath) watchDocument(docPath);

        const keepAlive = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(keepAlive);
          }
        }, 25000);

        req.on("close", () => {
          clearInterval(keepAlive);
          sseClients.delete(client);
          if (docPath) unwatchDocument(docPath);
        });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/tool") {
        const body = await readJsonBody(req);
        const toolName = String(body.name || "");
        if (!ALLOWED_WEB_TOOLS.has(toolName)) {
          sendJson(res, 403, { error: `Tool not allowed in web API: ${toolName}` });
          return;
        }
        const result = executeCoreTool(toolName, body.args || {});
        if (!result) {
          sendJson(res, 404, { error: `Unknown tool: ${toolName}` });
          return;
        }
        if (result.isError) {
          sendJson(res, 400, {
            isError: true,
            error: result.content?.[0]?.text || "Tool call failed",
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          text: result.content?.[0]?.text || "",
          structuredContent: result.structuredContent || {},
        });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/trigger-review") {
        const body = await readJsonBody(req);
        const result = triggerReviewSubmission({
          filePath: body.filePath,
          commentId: body.commentId || null,
          promptText: body.promptText || "",
        });
        if (typeof onTrigger === "function") {
          try {
            await onTrigger(result);
          } catch {
            // Non-fatal
          }
        }
        sendJson(res, 200, {
          ok: true,
          delivered: result.delivered,
          mode: result.delivered ? "mcp_wait" : "clipboard",
          pendingCount: result.pendingCount,
          promptText: result.promptText,
        });
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    } catch (err) {
      sendJson(res, 500, {
        isError: true,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const baseUrl = `http://${host}:${actualPort}`;

  function buildUrl(filePath = "", opts = {}) {
    const params = new URLSearchParams();
    params.set("mode", "web");
    if (filePath) params.set("file", resolveDocPath(filePath));
    if (opts.lang) params.set("lang", opts.lang);
    return `${baseUrl}/?${params.toString()}`;
  }

  async function close() {
    reviewEvents.off("doc_changed", onDocChanged);
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    for (const [, entry] of fileWatchers) {
      clearTimeout(entry.timer);
      for (const w of entry.watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
    }
    fileWatchers.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, host, port: actualPort, baseUrl, buildUrl, close };
}

export async function ensureSharedWebServer(options = {}) {
  if (!sharedInstance) {
    sharedInstance = await startWebServer(options);
  }
  return sharedInstance;
}
