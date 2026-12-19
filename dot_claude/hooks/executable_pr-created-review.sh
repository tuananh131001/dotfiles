#!/usr/bin/env bash
# PostToolUse(Bash) hook: after Claude creates a GitHub (gh) or Forgejo (fj) PR,
# tell Claude to run the armin-pr-review skill and post the review on that PR.
# Pi has a port of this hook in the .pi external (~/.pi/agent/extensions/pr-created-review.ts);
# keep the command matching and the message in step with it.
set -euo pipefail

input="$(cat)"
cmd="$(jq -r '.tool_input.command // ""' <<<"$input")"

if grep -Eq '(^|[;&|({[:space:]])gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)' <<<"$cmd"; then
  host="github"; cli="gh"
elif grep -Eq '(^|[;&|({[:space:]])fj([[:space:]]+-[^[:space:]]+([[:space:]]+[^-[:space:]][^[:space:]]*)?)*[[:space:]]+pr[[:space:]]+create([[:space:]]|$)' <<<"$cmd"; then
  host="forgejo"; cli="fj"
else
  exit 0
fi

out="$(jq -r '[.tool_response.stdout?, .tool_response.stderr?, (.tool_response|strings)] | map(select(. != null)) | join("\n")' <<<"$input" 2>/dev/null || true)"
url="$(grep -Eo 'https?://[^[:space:]"]+/pulls?/[0-9]+' <<<"$out" | tail -n1 || true)"
# gh always prints the PR URL on success; no URL means no PR was created.
[[ "$cli" == gh && -z "$url" ]] && exit 0
target="${url:-the PR just created (look it up with \`$cli pr\` for the current branch)}"

msg="A $host pull request was just created: $target.
Now invoke the armin-pr-review skill in PR mode for this PR, then post the resulting review as a comment on it with \`$cli pr comment\`. Do this before reporting back to the user."

jq -n --arg m "$msg" '{hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:$m}}'
