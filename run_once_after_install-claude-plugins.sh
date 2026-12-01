#!/usr/bin/env bash
# Register the agent-expert marketplace (the Forgejo clone chezmoi keeps at
# ~/.local/share/agent-expert) and install its plugin in Claude Code.
set -euo pipefail
command -v claude >/dev/null || exit 0
claude plugin marketplace add "$HOME/.local/share/agent-expert" || true
claude plugin install agent-expert@agent-expert || true
