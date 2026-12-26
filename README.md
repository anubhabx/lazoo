<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design-system/brand/lazoo-lockup-on-dark.svg">
    <img src="design-system/brand/lazoo-lockup-on-light.svg" alt="Lazoo" height="56">
  </picture>
</p>

# Lazoo

A local Windows desktop for running a small team of coding agents, each in its own native terminal UI.

The name is a blend of **lazy** and **zoo**: wake the right agent when work arrives, let the team coordinate, and keep the menagerie under control.

## What it is

- One lead agent plans work and delegates tasks to worker agents, and the workers can run on different harnesses (Codex, Claude Code, GitHub Copilot, OpenCode, Antigravity).
- Every agent runs in its own genuine native TUI. Lazoo does not replace or flatten each harness's own configuration, login or terminal.
- Approval requests and anything else that needs you land in an Inbox. Authority is set per task, and `ask` is the default.
- Several accounts per provider are supported, with isolated native profiles and per-provider routing policies. See [docs/ACCOUNT-ROUTING.md](docs/ACCOUNT-ROUTING.md).
- In Settings, share skills with selected harnesses and manage plugins for each profile. You can switch profiles or retry a slow read.
- Use the chat menu to archive it on this device. Search or restore it from Archived. Its history stays intact.
- Voice mode lets you dictate into the conversation, hear replies read aloud, or use a global push-to-talk hotkey. Speech to text runs on your computer by default.
- Workflows (preview) chain a schedule, agents, conditions and notices on a node canvas for work that repeats. Schedules fire only while the Lazoo window is open, and the feature will stay a work in progress for a while.
- Everything is local: a per-user daemon, a SQLite store and a named-pipe API. There is no Lazoo cloud service and no network listener by default.

## Status

Lazoo is pre-1.0 and Windows 10/11 only. Adapters exist for Codex, Claude Code, GitHub Copilot, OpenCode and Antigravity; Grok Build is excluded from v1. Verification depth differs by harness and by feature, so expect rough edges.

The slice-by-slice record of what is built and verified is in [docs/STATUS.md](docs/STATUS.md). The product design is in [docs/PROJECT-BRIEF.md](docs/PROJECT-BRIEF.md).

## Install

**The [v0.1.0 preview](https://github.com/anubhabx/lazoo/releases/tag/v0.1.0) is deprecated.** Claude Code sessions can time out on startup. Use a newer build only once it is published. See the [changelog](CHANGELOG.md), [pending changes](.changes/unreleased/) and any open [release preview](https://github.com/anubhabx/lazoo/pulls?q=is%3Apr+is%3Aopen+head%3Achore%2F74-release-next).

Download `Lazoo_<version>_x64-setup.exe` from the [releases page](https://github.com/anubhabx/lazoo/releases) and run it. The installer is not code-signed yet, so Windows SmartScreen warns on first run: choose **More info**, then **Run anyway**. Each release lists the installer's SHA-256 so you can check the download with `Get-FileHash`.

To build the same installer yourself:

```powershell
pwsh -File scripts\build-installer.ps1
```

It is a per-user Windows installer that needs no administrator rights. The installer places `lazoo-desktop.exe` (Start menu: Lazoo) and its service binaries in `%LOCALAPPDATA%\Programs\Lazoo`. Data stays in `%LOCALAPPDATA%\Lazoo`. Opening the app starts its local service.

## Build from source

You need Windows, the Rust toolchain pinned in `rust-toolchain.toml` (rustup installs it on first use), and Node 24.

```powershell
npm --prefix apps\lazoo-desktop\ui ci
npm --prefix apps\lazoo-desktop\ui run build
cargo build --workspace --release --locked
& .\target\release\lazoo-keeper.exe
```

Open the desktop from another terminal:

```powershell
& .\target\release\lazoo-desktop.exe
```

Closing the window leaves the service and the agents running. `lazooctl system shutdown` stops them. Set `LAZOO_DATA_ROOT` to point a test run at an isolated data folder.

For the frontend loop, run `cargo tauri dev` from `apps\lazoo-desktop` with Tauri CLI 2 installed. It starts Vite on `127.0.0.1:1420`.

## Architecture

| Executable | Role |
| --- | --- |
| `lazoo-desktop` | The Tauri 2 desktop shell. Shows conversations, the team, the Inbox and settings, and hosts each agent's native TUI. |
| `lazoo-keeper` | Supervises the daemon with a bounded restart policy and an emergency spool. |
| `lazood` | The daemon. Owns the SQLite store, the roster, native sessions, messages, conversations, tasks and the named-pipe API. |
| `lazooctl` | The command-line client for the daemon. |
| `lazoo-session-host` | Launch gate that places each native provider process tree in a daemon-owned Windows Job Object before the provider starts. |

| Crate | Role |
| --- | --- |
| `crates/lazoo-domain` | Core types and rules for employees, tasks, messages, conversations, incidents and the Inbox. |
| `crates/lazoo-ipc` | Authenticated named-pipe connections and framing. |
| `crates/lazoo-protocol` | The RPC request and result types shared by the daemon, CLI and desktop. |
| `crates/lazoo-providers` | Adapters for each harness, plus configuration discovery and the skills and plugins layer. |
| `crates/lazoo-runtime` | Windows runtime pieces: data root, Job Objects, terminals, single-instance locks, worktrees. |
| `crates/lazoo-store` | SQLite persistence and schema migrations. |

## CLI

`lazooctl` talks to the running daemon. Add `--json` for machine-readable output.

```powershell
lazooctl status
lazooctl project register C:\path\to\git-repository
lazooctl provider list
lazooctl employee create Rhea --provider codex --role Lead
lazooctl turn submit <conversation-id> --text "Describe the repository." --activate-if-needed
lazooctl task list
lazooctl approval list --state pending
lazooctl inbox list --filter all
```

The full command reference, with every option and exit code, is in [docs/STATUS.md](docs/STATUS.md) under "Build and run".

## Operating boundary

These limits come from the project brief and still hold:

- Windows first, one local user.
- Native provider sessions and terminals, not re-implemented ones.
- Git worktrees by default for assignments that edit files.
- Configurable authority per task: `ask`, `self-decision`, `full-autonomy` or `full-access` (no prompts and no sandbox), with `ask` as the default.
- A local control plane with no network listener by default.
- The desktop only sends actions the daemon offers it, through a fixed allowlist. It never names an executable.

## Repository layout

- `apps/` holds the five executables, and the desktop UI under `apps/lazoo-desktop/ui`.
- `crates/` holds the shared Rust libraries listed above.
- `docs/` holds the project brief, the status record, design specs, plans and verification notes.
- `scripts/` holds the installer build, the local gate and the acceptance scripts.
- `design-system/` holds the design system: tokens, the brand mark, the written spec and a living `reference.html`.

## Contributing

- Start from an issue. The full rules, for people and for coding agents, are in [AGENTS.md](AGENTS.md).
- Name branches `feat/`, `fix/`, `chore/`, `docs/` or `test/` followed by the issue number and a short description, for example `fix/61-terminal-size`.
- Write conventional commit subjects, for example `fix: stop a stale session from blocking restart`.
- Run `pwsh -File scripts/gate.ps1` before opening a PR. It runs the full local gate: format, clippy, tests, the release build and the acceptance scripts. CI is only a cheap backstop (format, UI check and clippy).
- Run heavy builds one at a time. Parallel cargo builds can exhaust memory and disk on a small machine.
- The design system lives in `design-system/` ([spec](design-system/README.md)). UI changes use its tokens and base components, and one primary button per view.
- Fill in the pull request template, and update the docs when behavior changes.

## License

MIT. See [LICENSE](LICENSE).
