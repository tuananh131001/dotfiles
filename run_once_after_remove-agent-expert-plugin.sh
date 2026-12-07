#!/usr/bin/env bash
# Skills are now linked into ~/.claude/skills by run_after_link-agent-skills.sh.
# Remove the old agent-expert plugin so they don't show up twice.
set -euo pipefail
command -v claude >/dev/null || exit 0
claude plugin uninstall agent-expert@agent-expert >/dev/null 2>&1 || true
claude plugin marketplace remove agent-expert >/dev/null 2>&1 || true
