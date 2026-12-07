#!/usr/bin/env bash
# Older machines cloned agent-expert from GitHub (now archived). chezmoi's git-repo
# external only pulls and never changes the remote, so repoint it before externals update.
set -euo pipefail
dir="$HOME/.local/share/agent-expert"
url="ssh://git@git.anhydride.dev:2222/anhnt/agent-expert.git"
[ -d "$dir/.git" ] || exit 0
[ "$(git -C "$dir" remote get-url origin 2>/dev/null)" = "$url" ] && exit 0
git -C "$dir" remote set-url origin "$url"
echo "agent-expert: origin -> $url"
