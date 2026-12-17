# Release 0.1.0 feedback verification

Date: 2026-12-17 (Asia/Calcutta). Branch: `fix/release-0.1.1`. Contract and decisions:
`docs/superpowers/specs/2026-12-17-release-feedback.md`.

## Why the installed release failed

| Seen | Cause | Change |
| --- | --- | --- |
| Every Claude Code employee failed with `LZ-SESSION-START-FAILED`, 15.1 s after trust was granted | Claude Code 2.1.351 changed its trust dialog's hint from "Enter to confirm" to "enter to confirm"; `native_startup.rs` required the old text, so the dialog was never answered | The dialog is recognised by its heading, options, pointer row and exact workspace, in any case |
| The turn said only "the recipient session could not be activated" | `turn.rs` dropped the session error, and the keeper discarded the daemon's output | The reason is part of the message; the keeper writes `logs/lazood/lazood.log`; a failed start logs its last screen |
| Skills showed "Lazoo cannot reach its local service" while the daemon was healthy | `skill.list` outlasted the 5 s read deadline with 157 skills, and a timeout was reported as offline | `LZ-DESKTOP-TIMEOUT` is its own failure; `skill.list` has the long deadline and hashes each folder once |
| The app was installed in `%TEMP%\lazoo-install-…` | `build-installer.ps1 -Verify` left its scratch folder as the remembered install location | `-Verify` restores the value; the installer ignores a remembered `%TEMP%` folder |
| Antigravity: "provider readiness probe failed" | Google wants the owner to verify the account; the probe discarded that answer | Reported as needing sign-in, with what to do. Only the owner can clear it |
| OpenCode refused to start when the data root was spelled with forward slashes | The home-directory check compared path text | Paths are compared by component; refusals show their reason |

## Live evidence (real harnesses, disposable data roots)

Two turns each through `lazooctl` on the fixed daemon, reply checked:

| Harness | Version | Model | Result |
| --- | --- | --- | --- |
| Claude Code | 2.1.351 | opus, high | 6.6 s, 3.0 s |
| Codex | 0.167.0-alpha.4.1 | gpt-6.1-terra, low | 8.7 s, 7.2 s |
| GitHub Copilot | 1.0.79 | default | 11.4 s, 2.3 s, after its one readiness prompt |
| OpenCode | 1.19.0 | opencode/deepseek-v4.1-flash-free | 4.9 s, 1.6 s, after its one readiness prompt |
| Antigravity | 1.5.32 | | Blocked on the owner's Google verification |

In the real desktop window (debug build, driven over CDP):

- Default team created; presets resolved to the newest offered version (`gpt-6.2-sol`,
  `gpt-6.3-astra`). Atlas answered a first message in a registered project.
- The Windows folder picker opened, returned the chosen folder, and the project registered. A folder
  that is not a repository is refused next to the field.
- Accounts showed the Codex login's email, plan and weekly window, and Antigravity's reason.
- Skills: 157 names on the owner's machine (read only). On a disposable home with 40 copied skills,
  "Bring all into library" turned 82 folders into direct links to one library of 40. The one
  differing copy that was not kept is in the backup folder with its edit, and every `SKILL.md`
  matches the original.

`provider.describe`: Claude Code 13 models in 2.3 s, Codex 9 in 3.6 s, OpenCode 81 in 2.0 s,
Copilot 26, Antigravity "needs attention" in 9.4 s.

## Not verified

- A complete browser sign-in through the new dialog (it would have opened the owner's browser). The
  login terminal is unchanged from 0.1.0; polling and naming are covered by tests.
- Bringing the owner's real skills into the library. That is the owner's choice to make in the app.
- Antigravity turns, until the account is verified.
