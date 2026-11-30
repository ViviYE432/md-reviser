#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${MD_REVISER_REPO_URL:-https://github.com/ViviYE432/md-reviser.git}"
INSTALL_DIR="${MD_REVISER_HOME:-$HOME/.md-reviser/repo}"

echo "==> Installing MD Reviser..."

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required. Please install Node.js first." >&2
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Error: Node.js >= 18 is required (found $(node -v))." >&2
  exit 1
fi

# If invoked directly inside a cloned repo, use current directory
if [ -f "./package.json" ] && [ -f "./bin/md-reviser.mjs" ]; then
  TARGET_DIR="$(pwd)"
else
  if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required for remote installation." >&2
    exit 1
  fi
  mkdir -p "$(dirname "$INSTALL_DIR")"
  if [ -d "$INSTALL_DIR/.git" ]; then
    echo "==> Updating existing installation at $INSTALL_DIR..."
    git -C "$INSTALL_DIR" pull --ff-only
  else
    echo "==> Cloning $REPO_URL -> $INSTALL_DIR..."
    git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
  fi
  TARGET_DIR="$INSTALL_DIR"
fi

echo "==> Installing Node dependencies..."
npm --prefix "$TARGET_DIR" install --omit=dev --no-audit --no-fund

if [ ! -f "$TARGET_DIR/server/dist/app.html" ]; then
  echo "==> Building visual review panel UI..."
  npm --prefix "$TARGET_DIR" run build:ui
fi

echo "==> Running interactive platform installer..."
node "$TARGET_DIR/bin/md-reviser.mjs" init "$@"
