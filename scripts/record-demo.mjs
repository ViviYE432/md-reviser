import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { executeCoreTool, waitForReviewSubmission } from "../server/core.mjs";
import { startWebServer } from "../server/web-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(REPO_ROOT, "demo-output");
const FRAMES_DIR = path.join(OUT_DIR, "frames");
const WORK_DIR = "/tmp/md-reviser-demo";
const GIF_OUT = path.join(REPO_ROOT, "docs", "assets", "demo.gif");
const MP4_OUT = path.join(OUT_DIR, "md-reviser-demo.mp4");

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function selectTextInPaper(page, needle) {
  const box = await page.evaluate((target) => {
    const paper = document.getElementById("doc-paper");
    if (!paper) return null;
    const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf(target);
      if (idx !== -1) {
        const el = node.parentElement;
        el?.scrollIntoView({ behavior: "instant", block: "center" });
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + target.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
    }
    return null;
  }, needle);

  if (!box) throw new Error(`Could not find text in paper: ${needle}`);
  await sleep(300);
  await page.evaluate(() => {
    document
      .getElementById("doc-pane")
      ?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await sleep(450);
}

async function addCommentViaUI(page, needle, commentText) {
  await selectTextInPaper(page, needle);
  await page.click("#btn-pop-annotate");
  await sleep(350);
  await page.type("#draft-comment-input", commentText, { delay: 16 });
  await sleep(350);
  await page.click("#btn-save-draft");
  await sleep(550);
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.rmSync(WORK_DIR, { recursive: true, force: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(GIF_OUT), { recursive: true });

  const sampleSrc = path.join(REPO_ROOT, "examples", "sample-paper.md");
  const docPath = path.join(WORK_DIR, "sample-paper.md");
  fs.copyFileSync(sampleSrc, docPath);

  const web = await startWebServer({ port: 0 });
  const url = web.buildUrl(docPath, { lang: "en" });
  console.log(`Recording demo against ${url}`);

  // Start a real waiter simulating an AI agent listening via wait_for_review_submission
  const waiterPromise = waitForReviewSubmission({ filePath: docPath, timeoutMs: 60000 }).then(
    async (submission) => {
      if (submission.timedOut) return;
      await sleep(1000);
      const [c1, c2, c3] = submission.comments;
      const proposals = [];
      if (c1) {
        proposals.push({
          commentId: c1.id,
          feedback:
            "Tightened informal phrasing ('really good at') into concise academic prose consistent with the rest of the paper.",
          originalText:
            "Our approach is really good at reducing token overhead while keeping task completion rates high across three long-horizon benchmarks.",
          proposedText:
            "ACR reduces average prompt token overhead by 62.7% while improving task completion rates across three long-horizon benchmarks.",
          needsConfirmation: false,
        });
      }
      if (c2) {
        proposals.push({
          commentId: c2.id,
          feedback:
            "Cross-section consistency fix: Section 2 defines the routing threshold as $\\tau_{\\text{gate}}$, whereas Section 3 wrote $\\lambda$. Unified to $\\tau_{\\text{gate}}$.",
          originalText:
            "When varying the routing parameter $\\lambda \\in \\{0.3, 0.5, 0.7\\}$, we observe a smooth trade-off between token efficiency and success rate",
          proposedText:
            "When varying the routing threshold $\\tau_{\\text{gate}} \\in \\{0.3, 0.5, 0.7\\}$, we observe a smooth trade-off between token efficiency and success rate",
          needsConfirmation: false,
        });
      }
      if (c3) {
        proposals.push({
          commentId: c3.id,
          feedback:
            "[Needs Confirmation] No A100/H100 latency measurements exist in this manuscript. Kept the sentence intact with an explicit placeholder rather than fabricating numbers.",
          originalText:
            "analyze latency overhead across different hardware backends.",
          proposedText:
            "analyze latency overhead across different hardware backends (e.g., [TBD: A100 vs. H100 latency]).",
          needsConfirmation: true,
        });
      }
      executeCoreTool("submit_proposals", { filePath: docPath, proposals });
    }
  );

  const executablePath = findChromeExecutable();
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 760 },
    colorScheme: "light",
    deviceScaleFactor: 1,
  });

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  const frames = [];
  let frameIndex = 0;

  cdp.on("Page.screencastFrame", async (ev) => {
    const idx = frameIndex++;
    const file = path.join(FRAMES_DIR, `frame_${String(idx).padStart(5, "0")}.png`);
    fs.writeFileSync(file, Buffer.from(ev.data, "base64"));
    frames.push({ file, ts: ev.metadata?.timestamp || Date.now() / 1000 });
    try {
      await cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId });
    } catch {
      // ignore if closing
    }
  });

  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector("#doc-paper h1");

  await cdp.send("Page.startScreencast", {
    format: "png",
    maxWidth: 1280,
    maxHeight: 760,
    everyNthFrame: 1,
  });

  await sleep(1200);

  // 1. Add 3 realistic comments
  await addCommentViaUI(
    page,
    "Our approach is really good at reducing token overhead",
    "Polish into concise academic prose."
  );

  await addCommentViaUI(
    page,
    "varying the routing parameter",
    "Check symbol consistency with Section 2."
  );

  await addCommentViaUI(
    page,
    "analyze latency overhead across different hardware backends",
    "Add exact A100 vs H100 latency numbers."
  );

  // 2. Click "Send to AI (3)" -> triggers waiter -> SSE auto-refreshes with diffs
  await sleep(450);
  await page.click("#btn-send-ai");
  await waiterPromise;
  await page.waitForSelector(".proposal-box");
  await sleep(1500);

  // 3. Accept Proposal #1 (Abstract polish)
  await page.locator("[data-accept]").first().click();
  await sleep(1100);

  // 4. Locate & Accept Proposal #2 (Cross-section symbol consistency fix)
  const cards = page.locator(".comment-card");
  await cards.nth(1).locator("button[data-locate]").click();
  await sleep(850);
  await cards.nth(1).locator("[data-accept]").click();
  await sleep(1100);

  // 5. Scroll sidebar to highlight Proposal #3 (Needs Confirmation guardrail)
  await cards.nth(2).scrollIntoViewIfNeeded();
  await sleep(1300);

  // 6. Brief EN -> 中文 -> EN showcase
  await page.click("#btn-lang");
  await sleep(1100);
  await page.click("#btn-lang");
  await sleep(800);

  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await context.close();
  await browser.close();
  await web.close();

  console.log(`Captured ${frames.length} crisp PNG frames.`);
  if (frames.length < 2) {
    throw new Error("Too few frames captured from screencast.");
  }

  // Build ffmpeg concat manifest with real timestamps
  const concatLines = [];
  for (let i = 0; i < frames.length; i++) {
    const duration =
      i < frames.length - 1
        ? Math.max(0.03, Math.min(2.0, frames[i + 1].ts - frames[i].ts))
        : 1.0;
    concatLines.push(`file '${frames[i].file}'`);
    concatLines.push(`duration ${duration.toFixed(4)}`);
  }
  concatLines.push(`file '${frames[frames.length - 1].file}'`);

  const concatFile = path.join(OUT_DIR, "frames.txt");
  fs.writeFileSync(concatFile, concatLines.join("\n") + "\n", "utf8");

  // Encode crisp H.264 MP4
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatFile,
      "-vf",
      "fps=24,scale=1280:760:flags=lanczos",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "19",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      MP4_OUT,
    ],
    { stdio: "inherit" }
  );

  // Encode lightweight high-quality GIF for README
  const palettePath = path.join(OUT_DIR, "palette.png");
  const filterScale = "fps=10,scale=960:-1:flags=lanczos";
  execFileSync(
    "ffmpeg",
    ["-y", "-i", MP4_OUT, "-vf", `${filterScale},palettegen=stats_mode=diff`, palettePath],
    { stdio: "inherit" }
  );
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      MP4_OUT,
      "-i",
      palettePath,
      "-lavfi",
      `${filterScale} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
      GIF_OUT,
    ],
    { stdio: "inherit" }
  );

  const mp4Size = (fs.statSync(MP4_OUT).size / 1024 / 1024).toFixed(2);
  const gifSize = (fs.statSync(GIF_OUT).size / 1024 / 1024).toFixed(2);
  console.log(`\nDone!\n  MP4: ${MP4_OUT} (${mp4Size} MB)\n  GIF: ${GIF_OUT} (${gifSize} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
