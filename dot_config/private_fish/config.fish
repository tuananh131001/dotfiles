# Brave Search API key from the OS keyring (stored once by chezmoi apply). Never
# call 1Password here: each new terminal session would prompt for approval.
if status is-interactive; and not set -q BRAVE_API_KEY[1]
    set -l brave_key
    if command -q security
        set brave_key (security find-generic-password -s brave-api-key -w 2>/dev/null)
    else if command -q secret-tool
        set brave_key (secret-tool lookup service brave-api-key 2>/dev/null)
    end
    test -n "$brave_key"; and set -gx BRAVE_API_KEY $brave_key
end
__cached_init starship init fish --print-full-init
__cached_init zoxide init fish

set -x EDITOR ~/.local/share/bob/nvim-bin/nvim
set -x VISUAL ~/.local/share/bob/nvim-bin/nvim

# SSH agent: a forwarded one wins: the one sshd just handed this login, else the
# stable link ~/.ssh/rc keeps (e.g. in the Tart VM); otherwise 1Password's (macOS
# or Linux path, where it exists). Keeping sshd's own socket matters because sshd
# runs ~/.ssh/rc through fish, and rc must see it to relink ~/.ssh/agent.sock.
set -l op_sock "$HOME/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
test -S $op_sock; or set op_sock $HOME/.1password/agent.sock
if set -q SSH_CONNECTION; and test -S "$SSH_AUTH_SOCK"; and test "$SSH_AUTH_SOCK" != "$op_sock"
    set -x SSH_AUTH_SOCK $SSH_AUTH_SOCK
else if test -S $HOME/.ssh/agent.sock
    set -x SSH_AUTH_SOCK $HOME/.ssh/agent.sock
else if test -S $op_sock
    set -x SSH_AUTH_SOCK $op_sock
end

# Over SSH nobody can approve the 1Password app's unlock prompt, so op signs in
# with the account password instead: `op signin | source`.
set -q SSH_CONNECTION; and set -gx OP_BIOMETRIC_UNLOCK_ENABLED false

fish_add_path /usr/local/mysql/bin/
fish_add_path /Users/anh.nt/.cargo/bin
fish_add_path ~/.bun/bin

# uv
fish_add_path "/Users/anh.nt/.local/bin"
fish_add_path $HOME/.local/bin

# Added by OrbStack: command-line tools and integration
# This won't be added again if you remove it.
source ~/.orbstack/shell/init2.fish 2>/dev/null || :
 set -x  XDEBUG_MODE coverage


# Auto update claude code
# set -x DISABLE_AUTOUPDATER 1 

__cached_init mise activate fish --shims

# Alias
alias amida="cd ~/Documents/amida"
alias claude-danger="claude --dangerously-skip-permissions"
alias amida-logs='cd /Users/anh.nt/Projects/hankoya/github-migration-athanko/hankoya_kagura/storage/logs/amida'
alias ssh_teamlike_1_prod='ssh -i ~/.ssh/teamlike_aws_ec2 -o ProxyCommand="aws ssm start-session --target %h --document-name AWS-StartSSHSession \
      --parameters portNumber=%p --region ap-northeast-1 --profile teamlikeprod" anh.nt@i-0a5d7ac47695f65f4'
alias deep50='mpv https://www.youtube.com/watch?v=YdEk_oLsIec'
alias deep25='mpv https://www.youtube.com/watch?v=l15BFT7RTEk'
alias ae-update='~/.local/share/agent-expert/install.sh'
alias ab-update='agent-browser upgrade; and agent-browser install'

# pnpm
set -gx PNPM_HOME "/Users/anh.nt/Library/pnpm"
if not string match -q -- $PNPM_HOME $PATH
  set -gx PATH "$PNPM_HOME" $PATH
end
# pnpm end

#nvim bob
fish_add_path ~/.local/share/bob/nvim-bin

# The next line updates PATH for the Google Cloud SDK.
fish_add_path /Users/anh.nt/Projects/swat/google-cloud-sdk/bin

# Pi
fish_add_path "/Users/anh.nt/.local/share/mise/installs/node/22.22.2/bin"

# Homebrew auto-update
set -x HOMEBREW_NO_AUTO_UPDATE 1

# VLC
alias vlc='/Applications/VLC.app/Contents/MacOS/VLC'


# Added by Antigravity CLI installer
set -gx PATH "/Users/anh.nt/.local/bin" $PATH

# Keep the opt-in CLI wrappers ahead of Homebrew and mise for child processes.
if test -x $HOME/.local/libexec/1password/fj
    fish_add_path --path --move $HOME/.local/libexec/1password
end
