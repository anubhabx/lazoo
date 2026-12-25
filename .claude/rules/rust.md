---
paths:
  - "**/*.rs"
  - "**/Cargo.toml"
  - "migrations/**"
---

# Rust work

## Where code goes

- A product decision that needs no I/O is a pure function in `lazoo-domain`, with table tests. The daemon calls it. A check that belongs to one crate, such as terminal size limits in `lazoo-runtime`, stays there.
- SQL lives only in `lazoo-store`. The daemon asks for an operation, not a query.
- Direct Windows calls live in `lazoo-runtime`, in `lazoo-ipc` for pipes, or in the desktop crate when only the window needs them.
- A new RPC gets its types in `lazoo-protocol` and its handler in the module under `apps/lazood/src/app/` that owns the concern. `app.rs` only dispatches: do not add logic there.
- Split a file by concern, not by size alone. Do not add to one that already holds several.

## Style

- Return `Result` with the crate's error type. `unwrap` and `expect` are for tests, and for an invariant that the message explains.
- Prefer an enum to a pair of booleans or a string with known values, and match it in full so that a new variant fails to compile.
- Borrow in parameters. Clone when ownership is needed, not to quiet the compiler.
- Keep items private, then `pub(crate)`, then `pub`.
- Generics and traits need two real types today. A test double alone is not a reason: use the scripted executables in `tests/fixtures`.
- New `unsafe` blocks stay small and carry a `// SAFETY:` comment that says why they hold.

## Async, processes and state

- File, SQLite and process waits do not run on the async runtime. Use `spawn_blocking`.
- Never hold a lock across an `.await`, a process start or a database call. The guard on the store's own connection is the one exception.
- Every task you spawn has an owner that stops it. Every channel and buffer has a bound.
- Every wait on something outside has a deadline and an error that names what was awaited.
- Changes to stored state are transactions that check the expected revision. A repeated request with the same key gives the same result.
- Write the state you intend before a side effect, so that a crash between the two can be recovered.

## Tests in the same file

`#[cfg(test)]` modules follow [tests.md](tests.md). Claude Code does not load it for them, so read it first.

## Schema and API changes

- A new column or table needs a reader in the same PR.
- New request fields are optional or versioned, so an older client gets a clear error and not a wrong result.
- Find every place that asserts the schema version with a search. Do not rely on a list from an earlier PR.
