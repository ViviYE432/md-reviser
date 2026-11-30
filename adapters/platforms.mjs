import fs from "node:fs";
import path from "node:path";
import os from "node:os";

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function upsertJsonMcpServer(configPath, serverName, serverConfig) {
  const cfg = readJsonSafe(configPath);
  if (!cfg.mcpServers || typeof cfg.mcpServers !== "object") {
    cfg.mcpServers = {};
  }
  cfg.mcpServers[serverName] = serverConfig;
  writeJsonAtomic(configPath, cfg);
}

function removeJsonMcpServer(configPath, serverName) {
  if (!fs.existsSync(configPath)) return false;
  const cfg = readJsonSafe(configPath);
  if (cfg.mcpServers && serverName in cfg.mcpServers) {
    delete cfg.mcpServers[serverName];
    writeJsonAtomic(configPath, cfg);
    return true;
  }
  return false;
}

function upsertTomlMcpServer(tomlPath, sectionName, { command, args }) {
  ensureDir(path.dirname(tomlPath));
  const existing = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : "";
  const escapedArgs = args.map((a) => JSON.stringify(a)).join(", ");
  const block = [
    `[mcp_servers.${sectionName}]`,
    `command = ${JSON.stringify(command)}`,
    `args = [${escapedArgs}]`,
  ].join("\n");

  const sectionRe = new RegExp(
    `\\[mcp_servers\\.${sectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\][\\s\\S]*?(?=\\n\\[|$)`,
    "m"
  );

  let next;
  if (sectionRe.test(existing)) {
    next = existing.replace(sectionRe, block);
  } else {
    const trimmed = existing.trimEnd();
    next = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  }
  fs.writeFileSync(tomlPath, next, "utf8");
}

function removeTomlMcpServer(tomlPath, sectionName) {
  if (!fs.existsSync(tomlPath)) return false;
  const existing = fs.readFileSync(tomlPath, "utf8");
  const sectionRe = new RegExp(
    `\\n?\\[mcp_servers\\.${sectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\][\\s\\S]*?(?=\\n\\[|$)`,
    "m"
  );
  if (!sectionRe.test(existing)) return false;
  const next = existing.replace(sectionRe, "").trim();
  fs.writeFileSync(tomlPath, next ? `${next}\n` : "", "utf8");
  return true;
}

function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

function copyDirRecursive(src, dest, exclude = new Set()) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (exclude.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d, exclude);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function removeIfExists(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function getClaudeDesktopConfigPath(homeDir) {
  if (process.platform === "darwin") {
    return path.join(
      homeDir,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "Claude", "claude_desktop_config.json");
  }
  return path.join(homeDir, ".config", "Claude", "claude_desktop_config.json");
}

export function getPlatforms({ repoRoot, homeDir = os.homedir() }) {
  const serverEntry = path.join(repoRoot, "server", "index.mjs");
  const skillSrc = path.join(repoRoot, "skills", "md-revise", "SKILL.md");
  const agentSrc = path.join(repoRoot, "agents", "md-reviser.md");
  const standardMcp = {
    command: "node",
    args: [serverEntry],
  };

  return [
    {
      id: "antigravity",
      name: "Antigravity",
      mode: "MCP App (embedded side pane) + Skill + Subagent",
      detect() {
        return (
          fs.existsSync(path.join(homeDir, ".gemini", "antigravity")) ||
          fs.existsSync(path.join(homeDir, ".gemini", "config", "plugins"))
        );
      },
      isInstalled() {
        return fs.existsSync(
          path.join(homeDir, ".gemini", "config", "plugins", "md-reviser", "plugin.json")
        );
      },
      install({ dryRun = false } = {}) {
        const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "md-reviser");
        const actions = [`Sync Antigravity plugin -> ${pluginDir}`];
        if (dryRun) return actions;

        ensureDir(pluginDir);
        copyFile(path.join(repoRoot, "plugin.json"), path.join(pluginDir, "plugin.json"));
        copyFile(path.join(repoRoot, "mcp_config.json"), path.join(pluginDir, "mcp_config.json"));
        copyFile(path.join(repoRoot, "package.json"), path.join(pluginDir, "package.json"));
        if (fs.existsSync(path.join(repoRoot, "README.md"))) {
          copyFile(path.join(repoRoot, "README.md"), path.join(pluginDir, "README.md"));
        }
        copyDirRecursive(
          path.join(repoRoot, "skills"),
          path.join(pluginDir, "skills")
        );
        copyDirRecursive(
          path.join(repoRoot, "agents"),
          path.join(pluginDir, "agents")
        );
        copyDirRecursive(
          path.join(repoRoot, "server"),
          path.join(pluginDir, "server"),
          new Set([".data", "node_modules"])
        );

        // Link root node_modules so server/index.mjs resolves dependencies cleanly
        const srcNm = path.join(repoRoot, "node_modules");
        const destNm = path.join(pluginDir, "node_modules");
        if (fs.existsSync(srcNm) && path.resolve(srcNm) !== path.resolve(destNm)) {
          removeIfExists(destNm);
          try {
            fs.symlinkSync(srcNm, destNm, "junction");
          } catch {
            copyDirRecursive(srcNm, destNm);
          }
        }
        return actions;
      },
      uninstall() {
        const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "md-reviser");
        removeIfExists(pluginDir);
        return [`Removed ${pluginDir}`];
      },
    },

    {
      id: "claude-code",
      name: "Claude Code",
      mode: "Local Web Studio (MCP + SSE) + Skill + Subagent",
      detect() {
        return (
          fs.existsSync(path.join(homeDir, ".claude")) ||
          fs.existsSync(path.join(homeDir, ".claude.json"))
        );
      },
      isInstalled() {
        const cfg = readJsonSafe(path.join(homeDir, ".claude.json"));
        return Boolean(cfg?.mcpServers?.["md-reviser"]);
      },
      install({ dryRun = false } = {}) {
        const mcpPath = path.join(homeDir, ".claude.json");
        const skillDest = path.join(homeDir, ".claude", "skills", "md-revise", "SKILL.md");
        const agentDest = path.join(homeDir, ".claude", "agents", "md-reviser.md");
        const actions = [
          `Register MCP server 'md-reviser' -> ${mcpPath}`,
          `Install skill -> ${skillDest}`,
          `Install subagent -> ${agentDest}`,
        ];
        if (dryRun) return actions;

        upsertJsonMcpServer(mcpPath, "md-reviser", standardMcp);
        copyFile(skillSrc, skillDest);
        copyFile(agentSrc, agentDest);
        return actions;
      },
      uninstall() {
        removeJsonMcpServer(path.join(homeDir, ".claude.json"), "md-reviser");
        removeIfExists(path.join(homeDir, ".claude", "skills", "md-revise"));
        removeIfExists(path.join(homeDir, ".claude", "agents", "md-reviser.md"));
        return ["Removed md-reviser from Claude Code"];
      },
    },

    {
      id: "claude-desktop",
      name: "Claude Desktop",
      mode: "Local Web Studio (MCP + SSE)",
      detect() {
        return fs.existsSync(path.dirname(getClaudeDesktopConfigPath(homeDir)));
      },
      isInstalled() {
        const cfg = readJsonSafe(getClaudeDesktopConfigPath(homeDir));
        return Boolean(cfg?.mcpServers?.["md-reviser"]);
      },
      install({ dryRun = false } = {}) {
        const cfgPath = getClaudeDesktopConfigPath(homeDir);
        const actions = [`Register MCP server 'md-reviser' -> ${cfgPath}`];
        if (dryRun) return actions;
        upsertJsonMcpServer(cfgPath, "md-reviser", standardMcp);
        return actions;
      },
      uninstall() {
        removeJsonMcpServer(getClaudeDesktopConfigPath(homeDir), "md-reviser");
        return ["Removed md-reviser from Claude Desktop"];
      },
    },

    {
      id: "codex",
      name: "OpenAI Codex",
      mode: "Local Web Studio (MCP + SSE) + Skill",
      detect() {
        return fs.existsSync(path.join(homeDir, ".codex"));
      },
      isInstalled() {
        const tomlPath = path.join(homeDir, ".codex", "config.toml");
        if (!fs.existsSync(tomlPath)) return false;
        return fs.readFileSync(tomlPath, "utf8").includes("[mcp_servers.md-reviser]");
      },
      install({ dryRun = false } = {}) {
        const tomlPath = path.join(homeDir, ".codex", "config.toml");
        const skillDest = path.join(homeDir, ".codex", "skills", "md-revise", "SKILL.md");
        const actions = [
          `Register [mcp_servers.md-reviser] -> ${tomlPath}`,
          `Install skill -> ${skillDest}`,
        ];
        if (dryRun) return actions;

        upsertTomlMcpServer(tomlPath, "md-reviser", standardMcp);
        copyFile(skillSrc, skillDest);
        return actions;
      },
      uninstall() {
        removeTomlMcpServer(path.join(homeDir, ".codex", "config.toml"), "md-reviser");
        removeIfExists(path.join(homeDir, ".codex", "skills", "md-revise"));
        return ["Removed md-reviser from OpenAI Codex"];
      },
    },

    {
      id: "workbuddy",
      name: "WorkBuddy",
      mode: "Local Web Studio (MCP + SSE) + Skill + Subagent",
      detect() {
        return fs.existsSync(path.join(homeDir, ".workbuddy"));
      },
      isInstalled() {
        const cfg = readJsonSafe(path.join(homeDir, ".workbuddy", "mcp.json"));
        return Boolean(cfg?.mcpServers?.["md-reviser"]);
      },
      install({ dryRun = false } = {}) {
        const mcpPath = path.join(homeDir, ".workbuddy", "mcp.json");
        const skillDest = path.join(homeDir, ".workbuddy", "skills", "md-revise", "SKILL.md");
        const agentDest = path.join(homeDir, ".workbuddy", "agents", "md-reviser.md");
        const actions = [
          `Register MCP server 'md-reviser' -> ${mcpPath}`,
          `Install skill -> ${skillDest}`,
          `Install subagent -> ${agentDest}`,
        ];
        if (dryRun) return actions;

        upsertJsonMcpServer(mcpPath, "md-reviser", standardMcp);
        copyFile(skillSrc, skillDest);
        copyFile(agentSrc, agentDest);
        return actions;
      },
      uninstall() {
        removeJsonMcpServer(path.join(homeDir, ".workbuddy", "mcp.json"), "md-reviser");
        removeIfExists(path.join(homeDir, ".workbuddy", "skills", "md-revise"));
        removeIfExists(path.join(homeDir, ".workbuddy", "agents", "md-reviser.md"));
        return ["Removed md-reviser from WorkBuddy"];
      },
    },

    {
      id: "dsh",
      name: "DeepSeek Harness (dsh)",
      mode: "Local Web Studio (MCP + SSE) + Skill + Subagent",
      detect() {
        return (
          fs.existsSync(path.join(homeDir, ".dsh")) ||
          fs.existsSync(path.join(homeDir, ".config", "dsh"))
        );
      },
      isInstalled() {
        const p1 = path.join(homeDir, ".dsh", "mcp.json");
        const p2 = path.join(homeDir, ".config", "dsh", "mcp.json");
        return (
          Boolean(readJsonSafe(p1)?.mcpServers?.["md-reviser"]) ||
          Boolean(readJsonSafe(p2)?.mcpServers?.["md-reviser"])
        );
      },
      install({ dryRun = false } = {}) {
        const baseDir = fs.existsSync(path.join(homeDir, ".config", "dsh"))
          ? path.join(homeDir, ".config", "dsh")
          : path.join(homeDir, ".dsh");
        const mcpPath = path.join(baseDir, "mcp.json");
        const skillDest = path.join(baseDir, "skills", "md-revise", "SKILL.md");
        const agentDest = path.join(baseDir, "agents", "md-reviser.md");
        const actions = [
          `Register MCP server 'md-reviser' -> ${mcpPath}`,
          `Install skill -> ${skillDest}`,
          `Install subagent -> ${agentDest}`,
        ];
        if (dryRun) return actions;

        upsertJsonMcpServer(mcpPath, "md-reviser", standardMcp);
        copyFile(skillSrc, skillDest);
        copyFile(agentSrc, agentDest);
        return actions;
      },
      uninstall() {
        for (const baseDir of [
          path.join(homeDir, ".dsh"),
          path.join(homeDir, ".config", "dsh"),
        ]) {
          removeJsonMcpServer(path.join(baseDir, "mcp.json"), "md-reviser");
          removeIfExists(path.join(baseDir, "skills", "md-revise"));
          removeIfExists(path.join(baseDir, "agents", "md-reviser.md"));
        }
        return ["Removed md-reviser from DeepSeek Harness (dsh)"];
      },
    },
  ];
}
