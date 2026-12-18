# Release 0.1.0 feedback: contracts and decisions

Owner feedback on the installed 0.1.0 (2026-12-17): sessions fail, projects need a folder picker,
skills are added one by one and listed several times, Accounts is confusing, model IDs are typed by
hand. This file fixes the shapes the backend and the desktop share. Evidence and results go in
`docs/verification/2026-12-17-release-feedback.md`.

## 1. `provider.describe` (read; no model prompt, no quota)

What one login can do, asked from the harness itself.

```typescript
// params
{ provider: string, accountId?: string | null, refresh?: boolean }
// result
{ version: 1, provider: string, accountId: string | null, observedAt: string,
  identity: {
    state: "signed-in" | "signed-out" | "action-needed" | "unknown",
    method: "subscription" | "api-key" | null,
    email: string | null, organization: string | null, plan: string | null,
    detail: string | null },          // fixed Lazoo text, never harness output
  models: Array<{ id: string, name: string, description: string | null, group: string | null,
    efforts: string[], defaultEffort: string | null, isDefault: boolean, older: boolean }>,
  modelsDetail: string | null,        // why models is empty
  windows: UsageWindow[] }            // same type as provider.accounts.usage
```

`accountId` null or omitted is the harness's own login on this computer. Sources, each verified on
the owner's machine:

| Harness | Identity | Models |
| --- | --- | --- |
| Claude Code | `claude -p --input-format stream-json --output-format stream-json --verbose --no-session-persistence`, one `control_request` `{"subtype":"initialize"}`, read the `control_response`, then kill. `response.account` = `{email, organization, subscriptionType, apiProvider}`; absent email means signed out | `response.models[]` = `{value, displayName, description, supportedEffortLevels?, overflow?}`. Drop `value == "default"` after using its `resolvedModel` to mark the default; `overflow: true` is `older` |
| Codex | `codex app-server` JSONL: `initialize`, `initialized`, `account/read` → `{account: {type, email, planType} \| null}`, `account/rateLimits/read` → windows | `model/list` → `data[]` = `{id, displayName, description, hidden, supportedReasoningEfforts[].reasoningEffort, defaultReasoningEffort, isDefault}`; skip `hidden` |
| OpenCode | unknown, no structured account | `opencode models`: one `backend/model` per line; `group` is the backend |
| Antigravity | `agy --print /usage --output-format json …` (the existing probe); `status: "ERROR"` is `action-needed` | `agy models`: `id<TAB>name` per line; ignore lines without a tab |
| GitHub Copilot | unknown unless ACP reports it | ACP `session/new` `models.availableModels[]` when advertised |
| API key, OpenAI protocol | `GET {base}/models` with the key: 200 signed-in, 401/403 action-needed | the same response |
| API key, Anthropic protocol | `GET {base}/v1/models` likewise | the same response |

Rules: the account's own launch environment and profile directory are used; every child is bounded
(20 s, 4 MiB) and lives in a Job Object; results are cached in memory per (provider, accountId),
10 minutes, and `refresh` bypasses the cache; concurrent calls for one key share one query. Emails
and plans are returned to the owner only: the daemon never logs or stores them or adds them to
events (the desktop names a signed-in account after its email, which is stored as that label). A failed query
is a result with `state: "unknown"` and a fixed `detail`, not an RPC error.

## 2. `skill.adopt` (mutation) and the inventory

```typescript
{ items: Array<{ name: string, path: string, checksum: string, seen: string[] }>, expectedRevision: number }
// -> SkillMutationResult (same as skill.install), outcome.method "skill.adopt"
```

`path` is the `canonicalPath` of the copy to keep. For each item, in one journalled transaction:
copy that content into Lazoo's library; replace every other real copy of that name in a personal
skill root, and the kept one, with a junction to the library; repoint junctions that led to one of
them. Every place that showed the skill still shows it, so no harness loses or gains a skill.
Content that differs from the kept copy is moved to the operation's private backup folder and
reported in the outcome, never deleted. `seen` is the checksum of every copy of that name the caller
listed. 1 to 256 items; a kept copy that changed, or a copy to be replaced whose content is neither
`checksum` nor in `seen`, refuses the whole call before the first change.

`SkillInventoryEntry` gains `adoptable: boolean`, `origin: "personal" | "harness" | "synced" |
"collection"` and `modifiedAt: string | null` (UTC with milliseconds, so text order is time order). Adoptable means: personal, a direct child of a skill
root whose folder name is the skill name, complete checksum, not managed. `.system` is `harness`,
Claude's `synced/` is `synced`, a skill deeper inside another folder is `collection`; `.trash` is not
scanned. `duplicate` is true only when one harness sees one name at two different canonical paths.
A name whose library copy differs is not adoptable and says so in `problems`. One call takes at most
256 MiB. `skill.unexpose` also accepts `paths`, to remove exactly the links a dialog names.
`SkillExposure` gains `shared: boolean`: the link sits in a folder several harnesses read
(`~/.agents/skills`, or `~/.claude/skills` for OpenCode), so removing it affects all of them.

## 3. Desktop decisions

- **Folders**: a native folder picker (`pick_folder`) wherever a path is asked for. Typing a path
  stays possible.
- **Accounts**: one harness at a time, one list. The first row is the login already on this
  computer. Each row says who it is (email, plan), not how it is stored. A radio chooses the account
  new sessions use; with two or more added accounts, "When it runs out" chooses stay, next in order
  or spread. Key pooling, base URL, model restrictions and reserves are under Advanced.
- **Add account** asks one question first: sign in with a subscription, or use an API key. Sign-in
  runs the harness's own login inside the dialog and polls `provider.describe` until it reports who
  signed in; the account is named after that email. A key is checked the same way.
- **Models** are chosen from `provider.describe`, grouped current, then older, with the harness
  default first and "Other model ID" last. Effort options come from the chosen model.
- **Skills**: one row per name. "Bring into library" takes everything adoptable at once and asks
  only about copies that differ.
