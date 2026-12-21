#!/usr/bin/env bash
# Install qmd, which powers pi-memory search (keyword/semantic/deep) for the
# pi-memory extension pinned in ~/.pi (see the .pi chezmoi external).
# Re-runs whenever this file changes; bump the pinned version to upgrade.
set -euo pipefail
command -v npm >/dev/null || exit 0

version="2.9.0"
if command -v qmd >/dev/null && [ "$(qmd --version 2>/dev/null | awk '{print $2}')" = "$version" ]; then
  exit 0
fi
npm install -g "@tobilu/qmd@${version}"

# pi-memory also auto-creates this collection on pi start; set it up now too
# when the memory dir already exists.
if [ -d "$HOME/.pi/agent/memory" ] && command -v qmd >/dev/null; then
  qmd collection add "$HOME/.pi/agent/memory" --name pi-memory >/dev/null 2>&1 || true
  qmd context add qmd://pi-memory/daily "Daily append-only work logs organized by date" >/dev/null 2>&1 || true
  qmd context add qmd://pi-memory/ "Curated long-term memory: decisions, preferences, facts, lessons" >/dev/null 2>&1 || true
fi
