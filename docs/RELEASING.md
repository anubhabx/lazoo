# Releasing Lazoo

## For every change

Use [Changie v1.27.0](https://github.com/miniscruff/changie/releases/tag/v1.27.0) from the repository root. One short entry should describe each outcome a user can recognize. Include migration steps in a Breaking entry. Fix the fragment when behavior changes during review.

```sh
changie new --kind Fixed --body "Describe what stopped failing." --interactive=false
changie merge --include-unreleased "## Unreleased" --dry-run
python -B scripts/release/notes.py
```

The Python checks use 3.11 or newer and the standard library. Commit the new YAML file under `.changes/unreleased/`. Each filename has a unique suffix for concurrent agents. Internal-only PRs need the `no-release-note` label and a line such as “No user-visible change — only the fixture changed.” The release notes check runs even for Markdown edits.

## Version policy

One version covers all workspace packages, the Tauri desktop, its installer and the Git tag. The private UI package is independent. While Lazoo is at 0.x, fixes and security corrections suggest a patch. Features, changed behavior, removals and breaking changes suggest a minor release. Review the highest proposed bump. The first replacement for v0.1.0 defaults to the already announced v0.1.1 if the workspace still says 0.1.1. Choose a higher explicit version if scope warrants it. Review the policy before 1.0.

## One draft release PR

1. Allow GitHub Actions to create pull requests in repository settings. Create the `no-release-note` label. Leave automatic release PRs off until the team is ready. The manual **Prepare release PR** action runs on main with `auto` or a specific `vX.Y.Z`. To refresh after every push to main, set the repository variable `LAZOO_RELEASE_PRS` to `true`.
2. The workflow rebuilds the candidate from the latest main and opens or updates one draft on `chore/74-release-next`. This is a dedicated bot branch. Edit fragments on main, never on this branch. Manual version overrides apply to one run. Repeat the override after another push if necessary.
3. Review the version, linked issues, migrations and limitations. The versioned Markdown is also the source of the GitHub release body. If an Actions-created PR does not trigger CI, dispatch CI manually on its branch. Run the local gate and check the app before approving a release. Recheck if main advances. Merge only with the owner's approval.
4. A merged version is a release candidate. GitHub Releases is the authority on available downloads. Do not reuse a published version or move its tag.

To rehearse preparation locally, use a disposable checkout. `python -B scripts/release/notes.py --prepare auto` consumes pending files, writes versioned notes and updates Cargo.toml, Cargo.lock and the desktop configuration. It neither pushes nor publishes. Run `python -B scripts/release/test_notes.py` to exercise preparation in temporary directories.

## Verify the Windows candidate

After the release PR is merged, run **Verify Windows release** on main with the exact tag from the changelog. Leave **Create a draft release** unchecked for a rehearsal. This workflow only runs on request.

- The Windows job has read access. It checks the version against the workspace, lockfile, Tauri and latest dated notes, and requires an empty unreleased queue. It runs the existing installer verification on an isolated runner. Never run that check against a user's installation.
- Staging rejects a missing or failed check, the wrong source commit, an unexpected filename, or a mismatched size or SHA-256. The run keeps the installer, checksum and draft notes in the `windows-candidate` artifact for three days. The installer is unsigned. For a local check of staging alone use `python -B scripts/release/test_stage.py`. It uses synthetic data.
- To create a draft, run the workflow with the box checked. It verifies a fresh candidate. A separate write-enabled job compares the transferred installer against the checksum and refuses to reuse a tag or release. It attaches only the EXE and its checksum. A failed upload can leave an incomplete draft. Inspect that draft before doing anything else.
- Review the commit, assets, digest, upgrade guidance and known limitations. Confirm the local gate and live-provider checks separately. Publish manually only after explicit owner approval. There is no automatic publication or tag replacement.
