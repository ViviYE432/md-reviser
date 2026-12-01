import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyReplacement,
  executeCoreTool,
  getReviewPath,
  triggerReviewSubmission,
  waitForReviewSubmission,
} from "../server/core.mjs";
import { getPlatforms } from "../adapters/platforms.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("applyReplacement disambiguates duplicate matches using context and preserves CRLF", () => {
  const doc = "Alpha beta.\r\n\r\nTarget sentence.\r\n\r\nGamma Target sentence. Delta.\r\n";
  const updated = applyReplacement(
    doc,
    "Target sentence.",
    "Revised sentence.",
    "Gamma ",
    " Delta."
  );
  assert.ok(updated.includes("\r\n"));
  assert.equal(
    updated,
    "Alpha beta.\r\n\r\nTarget sentence.\r\n\r\nGamma Revised sentence. Delta.\r\n"
  );
});

test("core review lifecycle: add -> propose -> accept -> sidecar clean", () => {
  const dir = mkTmpDir("md-reviser-core-");
  try {
    const docPath = path.join(dir, "paper.md");
    fs.writeFileSync(docPath, "# Title\n\nOur method is really good.\n", "utf8");

    const addRes = executeCoreTool("app_add_comment", {
      filePath: docPath,
      quote: "really good",
      comment: "Make more academic",
    });
    const cid = addRes.structuredContent.comment.id;
    assert.ok(cid.startsWith("c_"));
    assert.ok(fs.existsSync(getReviewPath(docPath)));

    const pending = executeCoreTool("get_review_comments", {
      filePath: docPath,
      status: "pending",
    });
    assert.equal(pending.structuredContent.comments.length, 1);

    const propRes = executeCoreTool("submit_proposals", {
      filePath: docPath,
      proposals: [
        {
          commentId: cid,
          feedback: "Replaced informal wording.",
          originalText: "Our method is really good.",
          proposedText: "Our method achieves strong empirical performance.",
          needsConfirmation: false,
        },
      ],
    });
    assert.deepEqual(propRes.structuredContent.updatedIds, [cid]);

    const accRes = executeCoreTool("app_accept_proposal", {
      filePath: docPath,
      commentId: cid,
    });
    assert.ok(
      accRes.structuredContent.markdown.includes(
        "Our method achieves strong empirical performance."
      )
    );
    assert.equal(accRes.structuredContent.review.comments[0].status, "resolved");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hybrid waiter: delivers directly when waiting, falls back when idle", async () => {
  const dir = mkTmpDir("md-reviser-wait-");
  try {
    const docPath = path.join(dir, "doc.md");
    fs.writeFileSync(docPath, "# Doc\n\nHello world.\n", "utf8");
    executeCoreTool("app_add_comment", {
      filePath: docPath,
      quote: "Hello",
      comment: "Polish",
    });

    // 1. No active waiter -> delivered: false (triggers clipboard fallback)
    const noWait = triggerReviewSubmission({ filePath: docPath, promptText: "test" });
    assert.equal(noWait.delivered, false);

    // 2. Active waiter -> delivered: true
    const waitPromise = waitForReviewSubmission({ filePath: docPath, timeoutMs: 5000 });
    const withWait = triggerReviewSubmission({ filePath: docPath, promptText: "test2" });
    assert.equal(withWait.delivered, true);
    const resolved = await waitPromise;
    assert.equal(resolved.timedOut, false);
    assert.equal(resolved.pendingCount, 1);

    // 3. Bare get_review_comments (no filePath) resolves from pending-trigger.json
    const autoComments = executeCoreTool("get_review_comments", { status: "pending" });
    assert.equal(autoComments.structuredContent.filePath, docPath);
    assert.equal(autoComments.structuredContent.resolvedFrom, "pending_trigger");
    assert.equal(autoComments.structuredContent.comments.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("all 6 platform adapters install and uninstall cleanly in isolated homeDir", () => {
  const fakeHome = mkTmpDir("md-reviser-home-");
  try {
    const platforms = getPlatforms({ repoRoot: REPO_ROOT, homeDir: fakeHome });
    assert.equal(platforms.length, 6);

    for (const p of platforms) {
      assert.equal(p.isInstalled(), false, `${p.id} should not be installed initially`);
      const actions = p.install();
      assert.ok(actions.length > 0, `${p.id} should return install actions`);
      assert.equal(p.isInstalled(), true, `${p.id} should report installed after install()`);
    }

    // Verify Codex TOML contains valid section
    const codexToml = fs.readFileSync(path.join(fakeHome, ".codex", "config.toml"), "utf8");
    assert.ok(codexToml.includes("[mcp_servers.md-reviser]"));

    // Verify Antigravity mcp_config uses portable `node` (not /usr/local/bin/node)
    const agyMcp = JSON.parse(
      fs.readFileSync(
        path.join(fakeHome, ".gemini", "config", "plugins", "md-reviser", "mcp_config.json"),
        "utf8"
      )
    );
    assert.equal(agyMcp.mcpServers.review.command, "node");

    // Uninstall all 6
    for (const p of platforms) {
      p.uninstall();
      assert.equal(p.isInstalled(), false, `${p.id} should be uninstalled cleanly`);
    }
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
