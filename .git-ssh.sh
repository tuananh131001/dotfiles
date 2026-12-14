#!/bin/sh
# Match Fish's socket priority at connection time, not when chezmoi was initialized.
for sock in "$HOME/.ssh/agent.sock" \
    "$HOME/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock" \
    "$HOME/.1password/agent.sock"; do
    if [ -S "$sock" ]; then
        export SSH_AUTH_SOCK="$sock"
        break
    fi
done
exec ssh "$@"
