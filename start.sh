#!/usr/bin/env bash
# Scheduler w/ Timeline for OBS launcher for macOS and Linux.
# Run ./start.sh (macOS users can double-click "Start Scheduler.command").
set -e
cd "$(dirname "$0")"

# Use the Node.js bundled with the release download, else one on PATH.
if [ -x "./runtime/node" ]; then
  NODE="./runtime/node"
elif command -v node >/dev/null 2>&1; then
  NODE="node"
else
  echo "Node.js was not found."
  echo "Download the ready-made release from the project's GitHub Releases page,"
  echo "or install Node.js 18 or newer (https://nodejs.org, or your package manager) and run this again."
  exit 1
fi

if [ ! -d "node_modules/express" ]; then
  echo "First run: installing dependencies..."
  npm install --omit=dev
fi

exec "$NODE" server/index.js
