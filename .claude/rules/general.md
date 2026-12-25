# Writing and changing code

For every task. The aim is a codebase that stays small and obvious.

## Before you write

1. Read the code you will change and its callers. Follow one real case from start to end.
2. Search for what you are about to write. If a helper, type, component or test fixture already does most of it, use it or extend it.
3. Say the smallest change that solves the issue. If it needs a new file, type or dependency, know why the existing ones will not do.

## Change only what the task needs

- Every changed line serves the issue. Do not rename, reformat, reorder or "clean up" code you happen to pass.
- Match the file you are in: its names, its error style, its comment density.
- Fix the cause where all callers meet, not once in each caller.
- Remove what your change makes unused: functions, parameters, styles, fixtures, docs.
- Something else wrong nearby becomes an issue. That includes older code that breaks these rules: do not copy it, and do not clean it up along the way.

## Anti-patterns

| Do not | Do |
| --- | --- |
| Add an interface, trait, factory or wrapper with one user | Call the thing directly. Extract at the second real use, if both change for the same reason. |
| Copy a block and edit it | Share the common part, or keep one version with a parameter. |
| Add an option, flag or fallback "in case" | Build what the issue asks for. |
| Add a boolean parameter that switches between two behaviours | Write two functions, or an enum when the caller has the choice. |
| Catch an error to log it and carry on | Return it. Handle it where something can be done about it. |
| Check for states the types or the caller already rule out | Validate once, where outside data enters. |
| Keep the old path beside the new one | Replace it and delete the old one. |
| Fix a race with a sleep or a longer timeout | Wait for the event or state you need. |
| Store a value that can be worked out from another | Work it out when it is read. |
| Split a function only to make it short | Split where a part has a name and a purpose of its own. |

## Comments and names

- A comment says why: a constraint, an outside bug, a limit. Do not describe what the next line does, and do not narrate the change ("now uses", "fixed", "new").
- Name things after what they are in this product: employee, session, turn, task, view. Avoid `Manager2`, `data`, `helper` and `utils`.

## Read your diff before the PR

- Could any hunk be left out and the issue still be solved? Leave it out.
- Is there a shorter version that is as clear? Use it.
- Does the same logic now live in two places?
- Would the new test fail without the change?
