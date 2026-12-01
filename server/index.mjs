import fs from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  APP_HTML_PATH,
  APP_URI,
  executeCoreTool,
  jsonResult,
  listMarkdownFiles,
  loadRecentFiles,
  loadReview,
  recordRecentFile,
  resolveDocPath,
  waitForReviewSubmission,
} from "./core.mjs";
import { ensureSharedWebServer, openInBrowser } from "./web-server.mjs";

const server = new Server(
  { name: "md-reviser", version: "1.0.1" },
  { capabilities: { tools: {}, resources: {}, logging: {} } }
);

function hostSupportsMcpApp() {
  if (process.env.MD_REVISER_MODE === "web" || process.env.MD_REVISER_FORCE_WEB === "1") {
    return false;
  }
  if (process.env.MD_REVISER_MODE === "mcp-app") {
    return true;
  }
  try {
    const caps = server.getClientCapabilities?.() || {};
    if (
      caps?.extensions?.["io.modelcontextprotocol/ui"] ||
      caps?.experimental?.ui ||
      caps?.experimental?.["io.modelcontextprotocol/ui"]
    ) {
      return true;
    }
    const clientInfo = server.getClientVersion?.();
    const clientName = String(clientInfo?.name || "").toLowerCase();
    if (clientName.includes("antigravity")) {
      return true;
    }
  } catch {
    // Fallback to web mode
  }
  return false;
}

const TOOLS = [
  {
    name: "open_review_panel",
    title: "MD Reviser",
    description:
      "Open or refresh the interactive MD Reviser visual review panel for a local Markdown file (or open the file picker if filePath is omitted). Automatically embeds as an MCP App in supported hosts (e.g. Antigravity) or opens the local web studio in your browser for CLI/desktop hosts.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description: "Optional absolute path to the Markdown (.md) file to review.",
        },
        openInBrowser: {
          type: "boolean",
          description:
            "Force opening the local web review panel in the default browser even on MCP App hosts.",
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "MD Reviser" },
          { type: "global", title: "MD Reviser" },
        ],
      },
    },
  },
  {
    name: "wait_for_review_submission",
    title: "Wait for Review Submission",
    description:
      "Wait for the user to finish annotating in the local web review panel and click 'Send to AI'. Returns immediately with pending comments once submitted, or returns timedOut: true if the timeout expires.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description:
            "Optional absolute path to the Markdown file to wait on. If omitted, listens for any file.",
        },
        timeoutSeconds: {
          type: "number",
          description: "Maximum seconds to wait (default 300, max 600).",
        },
      },
    },
  },
  {
    name: "get_review_comments",
    title: "Get Review Comments",
    description:
      "Read review comments and follow-up threads from a Markdown file's .md-reviews sidecar JSON. If filePath is omitted, automatically resolves the document most recently triggered via 'Send to AI' (or most recently reviewed).",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description:
            "Optional absolute path to the Markdown (.md) file. Omit when the user invokes /md-revise without specifying a path.",
        },
        status: {
          type: "string",
          enum: ["all", "pending", "open", "followup", "proposed", "resolved", "rejected"],
          description:
            "Filter comments by status. 'pending' returns both 'open' and 'followup'. Defaults to 'all'.",
        },
      },
    },
  },
  {
    name: "submit_proposals",
    title: "Submit Revision Proposals",
    description:
      "Attach AI feedback and proposed Markdown edits to comments in the review sidecar so the user can inspect inline red/green diffs and click Accept, Reject, or Follow-up in the visual panel (auto-refreshes open web tabs via SSE).",
    inputSchema: {
      type: "object",
      required: ["filePath", "proposals"],
      properties: {
        filePath: {
          type: "string",
          description: "Absolute path to the Markdown (.md) file.",
        },
        proposals: {
          type: "array",
          items: {
            type: "object",
            required: ["commentId", "feedback", "originalText", "proposedText"],
            properties: {
              commentId: { type: "string" },
              feedback: { type: "string" },
              originalText: { type: "string" },
              proposedText: { type: "string" },
              needsConfirmation: { type: "boolean" },
            },
          },
        },
      },
    },
  },
  // --- App-only tools (hidden from model, callable only by the MCP App UI) ---
  {
    name: "app_list_md_files",
    title: "List Markdown Files",
    description: "List recent and workspace Markdown files for the visual picker.",
    inputSchema: {
      type: "object",
      properties: {
        dirPath: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_load_document",
    title: "Load Markdown Document",
    description: "Load full Markdown content and review sidecar state.",
    inputSchema: {
      type: "object",
      required: ["filePath"],
      properties: {
        filePath: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_add_comment",
    title: "Add Review Comment",
    description: "Add a new highlighted comment to the document's review sidecar.",
    inputSchema: {
      type: "object",
      required: ["filePath", "quote", "comment"],
      properties: {
        filePath: { type: "string" },
        quote: { type: "string" },
        comment: { type: "string" },
        contextBefore: { type: "string" },
        contextAfter: { type: "string" },
        heading: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_update_comment",
    title: "Update Comment",
    description: "Edit the text of an existing comment.",
    inputSchema: {
      type: "object",
      required: ["filePath", "commentId", "comment"],
      properties: {
        filePath: { type: "string" },
        commentId: { type: "string" },
        comment: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_delete_comment",
    title: "Delete Comment",
    description: "Delete a comment from the review sidecar.",
    inputSchema: {
      type: "object",
      required: ["filePath", "commentId"],
      properties: {
        filePath: { type: "string" },
        commentId: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_add_followup",
    title: "Add Follow-up Reply",
    description: "Append a user follow-up reply to a comment thread and mark it for AI re-revision.",
    inputSchema: {
      type: "object",
      required: ["filePath", "commentId", "reply"],
      properties: {
        filePath: { type: "string" },
        commentId: { type: "string" },
        reply: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_accept_proposal",
    title: "Accept Proposal",
    description: "Apply a comment's proposed edit to the Markdown file and mark it resolved.",
    inputSchema: {
      type: "object",
      required: ["filePath", "commentId"],
      properties: {
        filePath: { type: "string" },
        commentId: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_reject_proposal",
    title: "Reject Proposal",
    description: "Reject a comment's current proposal without editing the Markdown file.",
    inputSchema: {
      type: "object",
      required: ["filePath", "commentId"],
      properties: {
        filePath: { type: "string" },
        commentId: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "app_reopen_comment",
    title: "Reopen Comment",
    description: "Reopen a resolved or rejected comment.",
    inputSchema: {
      type: "object",
      required: ["filePath", "commentId"],
      properties: {
        filePath: { type: "string" },
        commentId: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: "MD Reviser Visual Review Panel",
      description: "Google Docs-style Markdown review & annotation UI",
      mimeType: "text/html;profile=mcp-app",
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  if (!fs.existsSync(APP_HTML_PATH)) {
    throw new Error(`UI bundle not found at ${APP_HTML_PATH}. Run npm run build:ui.`);
  }
  const html = fs.readFileSync(APP_HTML_PATH, "utf8");
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

async function maybeStartLocalWeb(docPath = "", forceOpen = false) {
  const shouldOpenWeb = forceOpen || !hostSupportsMcpApp();
  if (!shouldOpenWeb) return null;

  const web = await ensureSharedWebServer({
    onTrigger: async (payload) => {
      try {
        await server.sendLoggingMessage({
          level: "info",
          logger: "md-reviser",
          data: {
            event: "review_submitted",
            filePath: payload.filePath,
            pendingCount: payload.pendingCount,
            commentId: payload.commentId,
          },
        });
      } catch {
        // Ignore if host does not support logging notifications
      }
    },
  });

  const webUrl = web.buildUrl(docPath);
  const opened = openInBrowser(webUrl);
  return { webUrl, opened, port: web.port };
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    if (name === "open_review_panel") {
      if (args.filePath) {
        const docPath = resolveDocPath(args.filePath);
        if (!fs.existsSync(docPath)) {
          return {
            isError: true,
            content: [{ type: "text", text: `File not found: ${docPath}` }],
          };
        }
        recordRecentFile(docPath);
        const review = loadReview(docPath);
        const openCount = review.comments.filter(
          (c) => c.status === "open" || c.status === "followup"
        ).length;
        const proposedCount = review.comments.filter(
          (c) => c.status === "proposed"
        ).length;

        const webInfo = await maybeStartLocalWeb(docPath, Boolean(args.openInBrowser));
        const webNote = webInfo
          ? ` Local web panel: ${webInfo.webUrl}${webInfo.opened ? " (opened in browser)" : ""}.`
          : "";

        return jsonResult(
          `Opened MD Reviser panel for ${docPath} (${openCount} pending, ${proposedCount} proposed, ${review.comments.length} total comments).${webNote}`,
          {
            mode: "document",
            filePath: docPath,
            fileName: path.basename(docPath),
            recentFiles: loadRecentFiles(),
            webUrl: webInfo?.webUrl || null,
            refreshToken: Date.now(),
          }
        );
      }

      const recentFiles = loadRecentFiles();
      const discovered = listMarkdownFiles(process.cwd());
      const webInfo = await maybeStartLocalWeb("", Boolean(args.openInBrowser));
      const webNote = webInfo
        ? ` Local web panel: ${webInfo.webUrl}${webInfo.opened ? " (opened in browser)" : ""}.`
        : "";

      return jsonResult(
        `Opened MD Reviser file picker (${recentFiles.length} recent files, ${discovered.files.length} workspace Markdown files).${webNote}`,
        {
          mode: "picker",
          recentFiles,
          cwd: discovered.root,
          workspaceFiles: discovered.files,
          webUrl: webInfo?.webUrl || null,
          refreshToken: Date.now(),
        }
      );
    }

    if (name === "wait_for_review_submission") {
      const timeoutSec = Math.min(600, Math.max(5, Number(args.timeoutSeconds || 300)));
      const result = await waitForReviewSubmission({
        filePath: args.filePath || "",
        timeoutMs: timeoutSec * 1000,
      });

      if (result.timedOut) {
        return jsonResult(
          `Timed out after ${timeoutSec}s waiting for review submission. The user can click 'Send to AI' at any time or paste the prompt in chat.`,
          result
        );
      }

      return jsonResult(
        JSON.stringify(
          {
            submitted: true,
            filePath: result.filePath,
            commentId: result.commentId,
            pendingCount: result.pendingCount,
            comments: result.comments,
          },
          null,
          2
        ),
        result
      );
    }

    const coreRes = executeCoreTool(name, args);
    if (coreRes) return coreRes;

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
