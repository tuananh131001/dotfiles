#!/usr/bin/env bash
# Link agent-expert skills (the clone chezmoi keeps at ~/.local/share/agent-expert)
# into ~/.agents/skills (Codex / Pi) and ~/.claude/skills (Claude Code, as /<name>).
set -euo pipefail
src="$HOME/.local/share/agent-expert/skills"
# Skills not to link; existing links to them are removed.
skip=" hc-subagent "
[ -d "$src" ] || exit 0
for dir in "$HOME/.agents/skills" "$HOME/.claude/skills"; do
  mkdir -p "$dir"
  for skill in "$src"/*/; do
    name="$(basename "$skill")"
    target="$dir/$name"
    if [[ "$skip" == *" $name "* ]]; then
      [ -L "$target" ] && rm "$target"
      continue
    fi
    [ -e "$target" ] && [ ! -L "$target" ] && continue
    ln -sfn "${skill%/}" "$target"
  done
done
