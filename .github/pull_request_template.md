## What and why

<!-- One to three sentences: what changed and the reason. -->

## How it was verified

<!-- List the commands you ran and the result. For code changes run
`pwsh -File scripts/gate.ps1` and paste its summary line (GATE PASS: n steps).
Docs-only changes may skip the gate. -->

## Release notes

<!-- Add a .changes/unreleased/*.yaml fragment for each user-visible outcome.
For internal work, use the no-release-note label and write “No user-visible change — ” followed by a reason. -->

## Screenshots

<!-- UI changes only. Delete this section otherwise. -->

## Checklist

- [ ] Branch is named `feat/`, `fix/`, `chore/`, `docs/` or `test/` plus the issue number (`feat/1234-add-foo`)
- [ ] Commit subjects follow conventional commits (`feat: ...`, `fix: ...`)
- [ ] No secrets and no `artifacts/` files are included
- [ ] Docs are updated when behavior changed
