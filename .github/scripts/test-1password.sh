#!/usr/bin/env bash
# Exercise the real chezmoi templates without accessing the desktop, vault or network.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp" XDG_CONFIG_HOME="$tmp/.config" XDG_DATA_HOME="$tmp/.local/share"
export PATH="$tmp/bin:$PATH" TMPDIR="$tmp/tmp"
unset GH_TOKEN GITHUB_TOKEN FJ_TOKEN FORGEJO_TOKEN GIT_CONFIG_GLOBAL
cd "$HOME"
src="$XDG_DATA_HOME/chezmoi"
mkdir -p bin tmp "$src/dot_config" "$src/dot_local"
cp -R "$root"/{.chezmoi.toml.tmpl,.chezmoiignore,.chezmoitemplates,modify_private_dot_gitconfig,run_after_backlog-key.sh.tmpl,run_after_fj-token.sh.tmpl,run_after_gh-login.sh.tmpl,run_before_setup-1password.sh.tmpl} "$src/"
cp -R "$root/dot_config/"{git,private_1Password} "$src/dot_config/"
cp -R "$root/dot_local/libexec" "$src/dot_local/"
printf '%s\n' '#!/bin/sh' 'touch "$HOME/hook-ran"' > "$src/.install-1password.sh"
printf '%s\n' 'bin="$HOME/bin"' > "$src/.chezmoitemplates/cli-path"
ssh-keygen -q -t ed25519 -N '' -f test-key
cat > bin/op <<'SH'
#!/bin/sh
set -eu
case "$1:$2" in
    'read:op://Test Vault/SSH Key/public key') cat "$HOME/test-key.pub" ;;
    'read:op://Test Vault/Forgejo/token') echo dummy-fj ;;
    'read:op://Test Vault/GitHub/token') echo dummy-gh ;;
    'read:op://Work/EI_BACKLOG_TOKEN/credential') echo dummy-backlog ;;
    *) exit 1 ;;
esac
SH
# Fake gh: a file stands in for the OS keyring; GH_NO_KEYRING mimics gh's plain-text fallback.
cat > bin/gh <<'SH'
#!/bin/sh
set -eu
store="$HOME/gh-keyring" hosts="$XDG_CONFIG_HOME/gh/hosts.yml"
case "$*" in
    'auth token --hostname github.com') cat "$store" 2>/dev/null || cat "$hosts" ;;
    'auth login --hostname github.com --git-protocol ssh --with-token')
        if [ -n "${GH_NO_KEYRING:-}" ]; then
            mkdir -p "${hosts%/*}"
            printf 'github.com:\n    oauth_token: %s\n' "$(cat)" > "$hosts"
        else
            cat > "$store"
        fi ;;
    'auth logout --hostname github.com') rm -f "$store" "$hosts" ;;
    *) exit 1 ;;
esac
SH
# Fake keyring CLIs: a file stands in for the macOS Keychain and the Secret Service.
# FJ_NO_KEYRING makes storing fail, like a locked or missing Secret Service.
cat > bin/security <<'SH'
#!/bin/sh
set -eu
store="$HOME/fj-keyring"
case "$*" in *backlog-api-key*) store="$HOME/backlog-keyring" ;; esac
case "$1" in
    find-generic-password) [ -s "$store" ] && cat "$store" ;;
    -i)
        line=$(cat)
        case "$line" in *backlog-api-key*) store="$HOME/backlog-keyring" ;; esac
        [ -z "${FJ_NO_KEYRING:-}" ] && printf '%s\n' "$line" | sed -n 's/^add-generic-password .* -w "\(.*\)"$/\1/p' > "$store" ;;
    *) exit 1 ;;
esac
SH
cat > bin/secret-tool <<'SH'
#!/bin/sh
set -eu
store="$HOME/fj-keyring"
case "$*" in *backlog-api-key*) store="$HOME/backlog-keyring" ;; esac
case "$1" in
    lookup) [ -s "$store" ] && cat "$store" ;;
    store) [ -z "${FJ_NO_KEYRING:-}" ] && cat > "$store" ;;
    *) exit 1 ;;
esac
SH
cat > bin/fj <<'SH'
#!/bin/sh
set -eu
case "$(uname)" in
    Darwin) data="$HOME/Library/Application Support/forgejo-cli.forgejo-cli" ;;
    Linux) data="$XDG_DATA_HOME/forgejo-cli" ;;
esac
jq -r '.hosts["git.anhydride.dev"].token' "$data/keys.json"
exit "${1:-0}"
SH
# Fake npx: show what the Backlog MCP wrapper would start.
cat > bin/npx <<'SH'
#!/bin/sh
echo "$BACKLOG_API_KEY $*"
SH
chmod +x bin/* "$src/.install-1password.sh"
# Fedora's pinned fj binary is installed separately from /usr/bin.
mkdir -p .local/libexec
cp bin/fj .local/libexec/fj

check_merge() {
    chezmoi dump-config --format json | jq -e '
        .merge.command == "nvim" and
        .merge.args == ["-d", "{{ .Destination }}", "{{ .Source }}", "{{ .Target }}"]
    ' >/dev/null
}
agent=.config/1Password/ssh/agent.toml
git config --global user.email old@example.org
git config --global alias.test status
chezmoi init --apply --promptBool 'Enable 1Password=false'
check_merge
[ ! -e "$agent" ]
[ ! -e hook-ran ] && [ ! -e .config/git/1password.pub ] && [ ! -e gh-keyring ] && [ ! -e fj-keyring ] || exit 1
[ "$(git config alias.test)" = status ]
git init -q repo
email() { git -C repo config user.email; }
[ "$(email)" = tuananh131001@gmail.com ]
git -C repo remote add origin ssh://git@git.anhydride.dev:2222/raksul/repo.git
[ "$(email)" = tuananh131001@gmail.com ]
for url in git@github.com:raksul/repo.git https://github.com/raksul/repo ssh://git@github.com/raksul/repo; do
    git -C repo remote add upstream "$url"
    [ "$(email)" = anh.nt@raksul.com ]
    git -C repo remote remove upstream
done
git -C repo remote set-url origin https://github.com/raksul-other/repo
[ "$(email)" = tuananh131001@gmail.com ]

chezmoi init --apply --prompt --promptBool 'Enable 1Password=true' --promptString '1Password vault=Test Vault' </dev/null
check_merge
[ -e hook-ran ]
[ "$(grep -E '^(item|vault) =' "$agent")" = 'item = "SSH Key"
vault = "Test Vault"
vault = "Personal"' ]
[ "$(<test-key.pub)" = "$(<.config/git/1password.pub)" ]
[ "$(git config commit.gpgsign)" = true ]
[ "$(git config tag.gpgsign)" = true ]
[ "$(git config gpg.format)" = ssh ]
# Substitute OpenSSH for the desktop signer and verify both signatures offline.
cp test-key .config/git/1password
printf 'tuananh131001@gmail.com %s\n' "$(<test-key.pub)" > signers
signed_git() { git -C repo -c gpg.ssh.program=ssh-keygen -c gpg.ssh.allowedSignersFile="$HOME/signers" "$@"; }
signed_git commit --allow-empty -qm test
signed_git tag -m test v0
signed_git verify-commit HEAD
signed_git verify-tag v0
# gh is logged in once into the keyring; there is no per-call wrapper.
wrap=$HOME/.local/libexec/1password
[ "$(<gh-keyring)" = dummy-gh ] && [ ! -e "$wrap/gh" ] || exit 1
rm gh-keyring
GH_NO_KEYRING=1 chezmoi apply 2>err
grep -q 'plain text' err
[ ! -e gh-keyring ] && [ ! -e .config/gh/hosts.yml ] || exit 1
chezmoi apply
[ "$(<gh-keyring)" = dummy-gh ]
# The fj token is stored in the keyring once; the wrapper reads it from there.
[ "$(<fj-keyring)" = dummy-fj ]
rm fj-keyring
FJ_NO_KEYRING=1 chezmoi apply 2>err
grep -q 'could not save' err
[ ! -s fj-keyring ]
chezmoi apply
[ "$(<fj-keyring)" = dummy-fj ]
[ "$("$wrap/fj")" = dummy-fj ]
[ "$(FJ_TOKEN=override "$wrap/fj")" = override ]
status=0
"$wrap/fj" 42 >/dev/null || status=$?
[ "$status" = 42 ]
if compgen -G "$TMPDIR/tmp.*" >/dev/null; then exit 1; fi
# The Backlog key is stored once too; its MCP wrapper reads it from the keyring.
[ "$(<backlog-keyring)" = dummy-backlog ]
[ "$("$wrap/backlog-mcp")" = 'dummy-backlog -y backlog-mcp-server' ]
printf '%s\n' '#!/bin/sh' 'exit 1' > bin/op
git config --global --add include.path '~/other.gitconfig'
# Logged in already: an ordinary apply must not touch the vault.
chezmoi apply
[ "$("$wrap/fj")" = dummy-fj ]
rm gh-keyring fj-keyring backlog-keyring
chezmoi apply 2>err
grep -q 'could not read the GitHub' err
grep -q 'could not read the Forgejo' err
grep -q 'could not read the Backlog' err
if "$wrap/backlog-mcp" 2>err; then exit 1; fi
grep -q 'no Backlog API key' err
[ ! -e gh-keyring ] && [ ! -e fj-keyring ] || exit 1
if "$wrap/fj" 2>err; then exit 1; fi
grep -q 'no Forgejo token' err
[ "$(FJ_TOKEN=override "$wrap/fj")" = override ]
[ "$(git config --get include.path)" = '~/other.gitconfig' ]
[ "$(git config --get-all include.path | grep -c identity.gitconfig)" = 1 ]
chezmoi init --apply --prompt --promptBool 'Enable 1Password=false'
check_merge
[ -s "$agent" ]
[ ! -e "$wrap/gh" ] && [ ! -e "$wrap/fj" ] && [ ! -e "$wrap/backlog-mcp" ] || exit 1
if git config --get commit.gpgsign; then exit 1; fi
echo '1Password bootstrap, identity, gh, fj and Backlog keyring and wrapper tests passed'
