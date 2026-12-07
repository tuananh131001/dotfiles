#!/usr/bin/env bash
# Link agent-expert skills (the clone chezmoi keeps at ~/.local/share/agent-expert)
# into ~/.agents/skills (Codex / Pi) and ~/.claude/skills (Claude Code, as /<name>).
set -euo pipefail
src="$HOME/.local/share/agent-expert/skills"
[ -d "$src" ] || exit 0
for dir in "$HOME/.agents/skills" "$HOME/.claude/skills"; do
  mkdir -p "$dir"
  for skill in "$src"/*/; do
    target="$dir/$(basename "$skill")"
    [ -e "$target" ] && [ ! -L "$target" ] && continue
    ln -sfn "${skill%/}" "$target"
  done
done
