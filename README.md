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
1Password RPM repository or Arch's `1password` and `1password-cli` AUR packages.
On macOS have Homebrew on `PATH` first. On Arch review the AUR packages before use.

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

Restart Fish after applying. It prepends `~/.local/libexec/1password` to `PATH`
for `gh`, `fj` and child processes; prepend it manually in other shells.
`gh` uses `op run` unless `GH_TOKEN` or `GITHUB_TOKEN` is supplied. `fj` uses
`FJ_TOKEN`, `FORGEJO_TOKEN` or `op read`, in that order. Because `fj` 0.7 needs
`keys.json`, its wrapper creates a private temporary directory per invocation
and removes it on exit. On macOS this temporarily replaces `HOME` for `fj`.
Neither wrapper migrates or removes credentials from previous CLI logins.

```bash
git config --get user.email   # inside the repo to check
gh auth status
fj -H git.anhydride.dev whoami
```

To disable, rerun `chezmoi init --prompt --apply` and choose **no**. This
removes the wrappers and managed signing settings. It leaves installed apps and
any existing SSH agent configuration in place.
Browser sessions are machine-local; sign in separately on each machine.
