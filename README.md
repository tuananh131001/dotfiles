## Quick Setup

`sh -c "$(curl -fsLS https://get.chezmoi.io)" -- init --apply tuananh131001`

Choose **no** at `Enable 1Password` for a CLI-only setup. The private
`agent-expert` external still requires SSH access to `git.anhydride.dev:2222`
(e.g. a forwarded agent or CI deploy key). Supported: macOS (brew), Arch (pacman),
Fedora incl. the KDE Plasma edition (dnf; tools Fedora doesn't package — skim,
bottom, jaq, sops, yazi — come from mise, and Geist Mono Nerd Font
is installed into `~/.local/share/fonts`).

### Desktop packages (Arch / Fedora KDE, opt-in)

On Fedora the `gui` group installs KDE-native apps (filelight, partitionmanager,
plasma-systemmonitor, dolphin, haruna, vlc) and
`terminal` pulls ghostty from the
`scottames/ghostty` COPR.

GUI apps, the terminal emulator, and the fcitx5 input method are **not** installed
automatically. Run them yourself after `chezmoi apply`:

```bash
~/.local/bin/install-desktop-packages.sh all       # everything
~/.local/bin/install-desktop-packages.sh gui       # baobab, nautilus, vlc, ...
~/.local/bin/install-desktop-packages.sh terminal  # ghostty
~/.local/bin/install-desktop-packages.sh input     # fcitx5 + unikey
```

Run with no arguments to see the full group listing.

### Usage

`chezmoi merge <file>` opens Neovim in diff mode with the destination, source
and rendered target. This works with or without 1Password.

**Update chezmoi source after editing a target file directly:**
```bash
chezmoi re-add ~/.tmux.conf
```

**Re-add all modified tracked files:**
```bash
chezmoi re-add
```

### 1Password (opt-in)

On an existing machine run `chezmoi init --prompt --apply`. Choose **yes**
and enter the vault name or ID (default `Development`). The choice persists.
The [pre-hook](https://www.chezmoi.io/user-guide/advanced/install-your-password-manager-on-init/)
installs missing components (Desktop and CLI) using Homebrew casks, the
1Password RPM or APT repository (Fedora, Debian/Ubuntu) or Arch's `1password`
and `1password-cli` AUR packages. On Linux it also installs `gnome-keyring`
unless a Secret Service (GNOME Keyring or KWallet) is already present.
On macOS have Homebrew on `PATH` first. On Arch review the AUR packages before use.
1Password ships the Debian desktop app for amd64 only.

Prepare these items in the chosen vault:

| Item | Field | Purpose |
| --- | --- | --- |
| `SSH Key` | `public key` | Shared SSH authentication and Git signing key |
| `GitHub` | `token` | One GitHub account with access to personal and Raksul repos |
| `Forgejo` | `token` | `git.anhydride.dev` API |

Sign in and enable **Settings → Developer → SSH agent** and **CLI integration**.
Chezmoi manages `~/.config/1Password/ssh/agent.toml` to offer `SSH Key` from
the selected vault first, followed by the keys in `Personal`. If you use other
vaults, review the [agent configuration](https://developer.1password.com/docs/ssh/agent/config/)
before replacing an existing file.
Register it for authentication and signing on GitHub and Forgejo. Verify both
emails on GitHub and authorize organization access as required. Only the public
key is cached. After rotating it or switching vaults, remove
`~/.config/git/1password.pub` and run `chezmoi apply` to refresh it.

Git 2.36+ reads a managed include at the end of `~/.gitconfig`, preserving
existing aliases, helpers and other settings. Any matching `github.com/raksul/`
remote (including an upstream) selects `anh.nt@raksul.com`; otherwise Git uses
`tuananh131001@gmail.com`. Repository-local settings still take precedence.
Only opted-in machines automatically sign commits and tags through 1Password.

When `gh` has no stored login, `chezmoi apply` reads `GitHub/token` once and
runs `gh auth login --with-token`. `gh` keeps the token in the macOS Keychain or
the Linux Secret Service, so later `gh` calls never prompt 1Password. Any process
running as you can read it with `gh auth token`, so prefer a fine-grained token
with an expiry. On Linux the keyring must be unlocked in your desktop session
(GNOME and KDE do this at login; other sessions need `pam_gnome_keyring`). If
`gh` can only store the token in plain text, the login is undone with a warning.
After rotating the token, run `gh auth logout` and then `chezmoi apply`.

`fj` works the same way. When the OS credential store has no Forgejo token,
`chezmoi apply` reads `Forgejo/token` once and saves it as `fj-token` for
`git.anhydride.dev`. On macOS it goes in the Keychain through `security`; on
Linux it goes in the Secret Service through `secret-tool`, which the 1Password
pre-hook installs when it is missing. If the token cannot be saved, the apply
warns and continues. After rotating the token, delete the stored copy
(`security delete-generic-password -s fj-token` or
`secret-tool clear service fj-token`) and run `chezmoi apply`.

The Brave Search API key follows the same pattern. When the OS credential
store has no `brave-api-key` entry, `chezmoi apply` reads
`BRAVE_API_KEY/credential` once and stores it there. Interactive Fish shells
export `BRAVE_API_KEY` from the keyring and never call 1Password, so new terminal
panes do not prompt. After rotating the key, delete the stored copy
(`security delete-generic-password -s brave-api-key` or
`secret-tool clear service brave-api-key`) and run `chezmoi apply`.

The Backlog API key works the same way. When the OS credential store has no
`backlog-api-key` entry, `chezmoi apply` reads
`op://Work/EI_BACKLOG_TOKEN/credential` once and stores it there. Point the
Backlog MCP server at `~/.local/libexec/1password/backlog-mcp` (full path, with
`BACKLOG_DOMAIN` in its `env`) instead of `op run`, so new agent sessions do not
prompt. Any process running as you can read the stored key. After rotating it,
delete the stored copy
(`security delete-generic-password -s backlog-api-key` or
`secret-tool clear service backlog-api-key`) and run `chezmoi apply`.

Restart Fish after applying. It prepends `~/.local/libexec/1password` to `PATH`
for `fj` and child processes; prepend it manually in other shells. The `fj`
wrapper uses `FJ_TOKEN`, `FORGEJO_TOKEN` or the stored token, in that order,
and never calls 1Password. Because `fj` 0.7 needs `keys.json`, the wrapper
creates a private temporary directory per invocation and removes it on exit.
On macOS this temporarily replaces `HOME` for `fj`. The wrapper does not
migrate or remove credentials from previous CLI logins.

```bash
git config --get user.email   # inside the repo to check
gh auth status
fj -H git.anhydride.dev whoami
```

To disable, rerun `chezmoi init --prompt --apply` and choose **no**. This
removes the `fj` wrapper and managed signing settings but keeps the stored `gh` and `fj` tokens. It leaves installed apps and
any existing SSH agent configuration in place.
Browser sessions are machine-local; sign in separately on each machine.
