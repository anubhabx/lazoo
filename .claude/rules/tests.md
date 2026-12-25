---
paths:
  - "**/tests/**"
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "scripts/acceptance/**"
  - "scripts/gate.ps1"
---

# Tests

- Watch a new test fail for the reason you expect before you make it pass.
- Test what a caller or user can observe. A test that repeats the implementation, or only checks that a mock was called, protects nothing.
- One behaviour per test, and a name that states it: `closes_a_view_whose_revision_moved_on`.
- Use the smallest level that can fail: a pure function, then a crate test, then the daemon, then an acceptance script.
- Reuse the fixtures and helpers that are there. Extend one before adding another.
- No sleeps. Wait for a condition with a deadline, or use a paused clock.
- No network, no model turns, no real user data, and no dependence on the order in which tests run.
- A flaky test is a bug in the test or in the code. Find out which; do not add a retry.
- Do not loosen an assertion, a budget or a timeout to get a pass. If the expectation is wrong, say why in the PR.
- When several cases differ only in data, use one table.
