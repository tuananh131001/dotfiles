#!/bin/sh
# chezmoi runs this before every source-state read. Never unlock the vault here.
set -eu

os=$(uname -s)
case "$os" in
    Darwin) app=/Applications/1Password.app ;;
    Linux)  app=/opt/1Password/1password ;;
    *) echo "Unsupported 1Password platform: $os" >&2; exit 1 ;;
esac

set --
[ -e "$app" ] || set -- "$@" 1password
command -v op >/dev/null 2>&1 || set -- "$@" 1password-cli

# gh and the fj wrapper keep their tokens in the Secret Service; without one gh
# falls back to plain text. The fj token is stored and read with secret-tool.
keyring= secret=
if [ "$os" = Linux ]; then
    keyring=gnome-keyring
    for provider in gnome-keyring-daemon ksecretd kwalletd6 kwalletd5; do
        command -v "$provider" >/dev/null 2>&1 && keyring= && break
    done
    command -v secret-tool >/dev/null 2>&1 || secret=libsecret
fi
[ "$#" -gt 0 ] || [ -n "$keyring$secret" ] || exit 0

if [ "$os" = Darwin ]; then
    if ! command -v brew >/dev/null 2>&1; then
        echo 'Install Homebrew and add it to PATH, then rerun chezmoi apply.' >&2
        exit 1
    fi
    exec brew install --cask "$@"
fi

. /etc/os-release
case "$ID" in
    fedora)
        if [ ! -f /etc/yum.repos.d/1password.repo ]; then
            sudo rpm --import https://downloads.1password.com/linux/keys/1password.asc
            sudo tee /etc/yum.repos.d/1password.repo >/dev/null <<'REPO'
[1password]
name=1Password Stable Channel
baseurl=https://downloads.1password.com/linux/rpm/stable/$basearch
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=https://downloads.1password.com/linux/keys/1password.asc
REPO
        fi
        sudo dnf install "$@" $keyring $secret
        ;;
    arch)
        sudo pacman -S --needed base-devel git $keyring $secret
        tmp=$(mktemp -d)
        trap 'rm -rf "$tmp"' EXIT
        curl -fsSL https://downloads.1password.com/linux/keys/1password.asc -o "$tmp/key.asc"
        gpg --import "$tmp/key.asc"
        for pkg do
            # PKGBUILDs execute code. Don't run an unreviewed AUR HEAD in a hook.
            case "$pkg" in
                1password) rev=570ad1fd29c4d86a234ebf0d13e217c03591ff68 ;;
                1password-cli) rev=0b63688df9a8bd6b25bca8e775b2bb3ba6aa0c9b ;;
            esac
            git clone --no-checkout "https://aur.archlinux.org/$pkg.git" "$tmp/$pkg"
            (cd "$tmp/$pkg" && git checkout --detach "$rev" && makepkg -si --needed)
        done
        ;;
    debian|ubuntu)
        list=/etc/apt/sources.list.d/1password.list
        if [ "$#" -gt 0 ] && [ ! -f "$list" ]; then
            # 1Password publishes the desktop app for amd64 only; arm64 gets the CLI.
            arch=$(dpkg --print-architecture)
            keys=/usr/share/keyrings/1password-archive-keyring.gpg
            sudo apt-get install curl gpg
            curl -fsSL https://downloads.1password.com/linux/keys/1password.asc |
                sudo gpg --dearmor --yes --output "$keys"
            echo "deb [arch=$arch signed-by=$keys] https://downloads.1password.com/linux/debian/$arch stable main" |
                sudo tee "$list" >/dev/null
            sudo apt-get update
        fi
        sudo apt-get install "$@" $keyring ${secret:+libsecret-tools}
        ;;
    *) echo "Unsupported 1Password distribution: $ID" >&2; exit 1 ;;
esac
