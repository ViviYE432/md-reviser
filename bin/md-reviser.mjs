#!/usr/bin/env node
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { getPlatforms } from "../adapters/platforms.mjs";
import { openInBrowser, startWebServer } from "../server/web-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function printHelp() {
  console.log(`
MD Reviser CLI v1.0.0

Usage:
  md-reviser init [options]          Interactive installer for 6 AI platforms
  md-reviser open [file.md] [opts]   Launch standalone Local Web Review Studio
  md-reviser serve                   Run the MCP stdio server
  md-reviser status                  Check installation status across platforms
  md-reviser uninstall [options]     Remove md-reviser configs from platforms

Options for init / uninstall:
  --all                              Target all 6 platforms
  --platforms <p1,p2,...>            Comma-separated IDs:
                                     antigravity, claude-code, claude-desktop,
                                     codex, workbuddy, dsh
  --yes, -y                          Non-interactive (install detected platforms)
  --dry-run                          Preview changes without writing files

Options for open:
  --port <number>                    HTTP port (default: random free port)
  --lang <en|zh>                     Initial UI language
  --no-open                          Do not auto-open the browser
`);
}

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--all") flags.all = true;
    else if (tok === "--yes" || tok === "-y") flags.yes = true;
    else if (tok === "--dry-run") flags.dryRun = true;
    else if (tok === "--no-open") flags.noOpen = true;
    else if (tok === "--help" || tok === "-h") flags.help = true;
    else if (tok === "--platforms" && argv[i + 1]) flags.platforms = argv[++i];
    else if (tok === "--port" && argv[i + 1]) flags.port = Number(argv[++i]);
    else if (tok === "--lang" && argv[i + 1]) flags.lang = argv[++i];
    else flags._.push(tok);
  }
  return flags;
}

async function runStatus() {
  const platforms = getPlatforms({ repoRoot: REPO_ROOT });
  console.log("\nMD Reviser Platform Status:\n");
  for (const p of platforms) {
    const detected = p.detect() ? "detected" : "not found";
    const installed = p.isInstalled() ? "INSTALLED" : "not installed";
    console.log(
      `  ${p.id.padEnd(15)} ${p.name.padEnd(24)} [${installed.padEnd(13)}] (${detected})`
    );
  }
  console.log("");
}

async function runInit(flags) {
  const platforms = getPlatforms({ repoRoot: REPO_ROOT });
  let selected = [];

  if (flags.all) {
    selected = platforms;
  } else if (flags.platforms) {
    const ids = new Set(flags.platforms.split(",").map((s) => s.trim().toLowerCase()));
    selected = platforms.filter((p) => ids.has(p.id));
    if (!selected.length) {
      console.error(`No matching platforms for: ${flags.platforms}`);
      process.exit(1);
    }
  } else if (flags.yes || !process.stdin.isTTY) {
    selected = platforms.filter((p) => p.detect());
    if (!selected.length) {
      console.log("No supported AI platforms auto-detected. Use --all or --platforms <ids>.");
      return;
    }
  } else {
    console.log("\nMD Reviser · Cross-Platform Installer\n");
    platforms.forEach((p, idx) => {
      const tag = p.detect() ? "detected" : "not detected";
      const inst = p.isInstalled() ? " · installed" : "";
      console.log(`  [${idx + 1}] ${p.name.padEnd(24)} (${tag}${inst}) — ${p.mode}`);
    });
    console.log("  [a] All 6 platforms");

    const detectedIndices = platforms
      .map((p, i) => (p.detect() ? i + 1 : null))
      .filter(Boolean);
    const defaultAnswer = detectedIndices.length ? detectedIndices.join(",") : "a";

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (
      await rl.question(`\nSelect platforms to configure [${defaultAnswer}]: `)
    ).trim();
    rl.close();

    const choice = answer || defaultAnswer;
    if (choice.toLowerCase() === "a" || choice.toLowerCase() === "all") {
      selected = platforms;
    } else {
      const picks = choice.split(/[,\s]+/).filter(Boolean);
      selected = picks
        .map((tok) => {
          const num = Number(tok);
          if (!Number.isNaN(num) && num >= 1 && num <= platforms.length) {
            return platforms[num - 1];
          }
          return platforms.find((p) => p.id === tok.toLowerCase());
        })
        .filter(Boolean);
    }
  }

  if (!selected.length) {
    console.log("No platforms selected. Exiting.");
    return;
  }

  console.log(flags.dryRun ? "\n[Dry Run] Planned changes:\n" : "\nConfiguring platforms:\n");
  for (const p of selected) {
    console.log(`→ ${p.name}`);
    const actions = p.install({ dryRun: Boolean(flags.dryRun) });
    for (const act of actions) {
      console.log(`    ✓ ${act}`);
    }
  }
  console.log(
    flags.dryRun
      ? "\nDry run complete. Re-run without --dry-run to apply.\n"
      : "\nDone! Restart your AI host to load MD Reviser.\n"
  );
}

async function runUninstall(flags) {
  const platforms = getPlatforms({ repoRoot: REPO_ROOT });
  let selected = platforms;
  if (flags.platforms) {
    const ids = new Set(flags.platforms.split(",").map((s) => s.trim().toLowerCase()));
    selected = platforms.filter((p) => ids.has(p.id));
  }
  for (const p of selected) {
    if (flags.all || flags.platforms || p.isInstalled()) {
      const msgs = p.uninstall();
      for (const m of msgs) console.log(`✓ ${m}`);
    }
  }
}

async function runOpen(flags) {
  const filePath = flags._[0] ? path.resolve(flags._[0]) : "";
  const web = await startWebServer({ port: flags.port || 0 });
  const url = web.buildUrl(filePath, { lang: flags.lang });
  console.log(`\nMD Reviser Local Web Studio running at:\n  ${url}\n`);
  console.log("Press Ctrl+C to stop.\n");
  if (!flags.noOpen) {
    openInBrowser(url);
  }
  process.on("SIGINT", async () => {
    await web.close();
    process.exit(0);
  });
}

const [cmd, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

if (!cmd || cmd === "--help" || cmd === "-h" || flags.help) {
  printHelp();
  process.exit(0);
}

switch (cmd) {
  case "init":
    await runInit(flags);
    break;
  case "status":
    await runStatus();
    break;
  case "uninstall":
    await runUninstall(flags);
    break;
  case "open":
    await runOpen(flags);
    break;
  case "serve":
    await import("../server/index.mjs");
    break;
  default:
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
}
