---
paths:
  - "crates/lazoo-providers/**"
  - "apps/lazood/src/app/terminal*"
  - "apps/lazood/src/app/terminal/**"
---

# Harness work

The harness CLIs change often and without notice. Most breakage so far came from depending on something they never promised.

- Prefer a documented interface: hooks, a protocol, JSON output, a settings file. Read the screen only when there is no other way.
- When you must read the screen, depend on what the answer depends on, never on headings or wording. Parse it as rows and columns, not as raw bytes. Refuse when unsure.
- Check each flag and field in the installed version's `--help` or schema and in current docs, and write down which version you checked.
- Ignore unknown fields and events. Reject a missing one that you need, and name it.
- One adapter per harness. A difference between harnesses belongs in its adapter: do not add another check on the provider name to the daemon or the UI.
- Never print, log or store a credential. Pass secrets through the environment or standard input, not through arguments.
- Do not pass a flag that widens permissions unless the user chose that mode.
- Keep a captured sample of the real output as a test fixture, with paths, names and account details removed.
- A live probe uses a throwaway folder and data root and sends no prompt. If a model turn was run, report it. In Claude Code, a `!` command also starts one.
