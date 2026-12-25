---
paths:
  - "apps/lazoo-desktop/ui/**"
  - "design-system/**"
---

# UI work

React 19, TypeScript and Vite inside a Tauri window. How it looks is defined in `design-system/README.md`; read that before adding anything visible.

## Where code goes

```text
apps/lazoo-desktop/ui/src/
  pages/        one component per route, named after it
  components/   used by more than one page, or by the app frame
    primitives.tsx   Button, Dialog, Menu, Field, Section and the other base parts
    <feature>/       parts of one large feature, e.g. workflow/
  lib/          no JSX beyond a context or hook: store, bridge, controllers, pure functions
    <feature>/       logic of one feature, e.g. voice/, workflows/
  styles/       components.css for primitives, app.css for pages, one file for a large feature
  test/         fake bridge and fixtures
```

- Imports point one way: `pages` to `components` to `lib`. A component never imports from a page. If it needs something there, move that part to `components/`.
- A part used by one page stays in that page's file until the file is hard to follow. Then give the page a folder in `components/`, as `workflow/` does.
- Several pages are already over 900 lines. Do not add a new section to them: put it in its own file and render it from the page.
- A test sits beside the file it tests.

## State: one owner each

| State | Owner |
| --- | --- |
| Daemon data that several views show, the route, toasts | `Store` in `lib/store.ts`, read with `useAppState` |
| Daemon data for one page | `useRead` in that page |
| Something long-lived with its own lifecycle (terminals, voice, workflows) | A controller class in `lib/`, created in `App.tsx`, shared through a context |
| Open, closed, hovered, typed text | `useState` in the component that uses it |
| A preference that survives a restart | The daemon if it changes behaviour, `readStorage` and `writeStorage` if it only changes the view |

- The daemon is the source of truth. Do not keep a second copy of its data, and do not guess a result: send the action, then show what comes back.
- Refresh on events through `modelsForEvent`. Do not add a timer for something the daemon already announces.
- Do not add a state library, a data-fetching library or a new context without an issue the owner has agreed to.
- Snapshots are immutable. A `getSnapshot` that builds a new object on each call makes React render forever.

## Components

- Work values out while rendering. Do not copy props or store data into state, and do not use an effect to keep two pieces of state in step.
- Use an effect only to connect to something outside React: a subscription, a timer, the DOM, a terminal. Return its cleanup. Ignore a reply that arrives after the component has gone or its input has changed.
- To reset a component for another item, give it a `key`.
- Work caused by a click belongs in the click handler, not in an effect that watches for the result.
- Add `useMemo`, `useCallback` or `memo` when something measurably re-renders too often or needs a stable identity, not by habit.
- Pass a component what it shows, not the whole store. More than about seven props means it does two jobs.
- No component defined inside another component. No index as a `key` in a list that can change.

## Daemon calls

- `lib/bridge.ts` is the only door to Rust. Types in `lib/protocol.ts` mirror `lazoo-protocol`; change both together. No `any` at this boundary.
- A new method must be in the allowlist in `apps/lazoo-desktop/src/client.rs`.
- Actions the daemon describes go through `store.act`; other changes go through `store.mutate`, which handles keys, busy state and errors.

## Styles

- Colours, sizes, spacing, radii and motion come from tokens. No hex values, no one-off pixel sizes, and no inline `style` except for a value computed at run time.
- Use a primitive before writing markup, and extend a primitive before writing a second one.
- Reuse a class before adding one, and delete the classes your change leaves unused.
- One primary button per view. No gradients, glow, decorative icons or cards inside cards.

## Every view handles

- Loading, empty, error, and very long names or paths.
- Keyboard only: visible focus, a sensible order, Escape closes what opened. Icon buttons have a label.
- A narrow window, and reduced motion.
- Being left and reopened, without leaking a listener, a stream or a WebGL context.

Text is short and plain. An error says what happened and what to do next.

## Check

1. Test through what the user sees, with the fake bridge in `src/test/fakeBridge.ts`. Query by role and name, not by class.
2. Run `npm run check` in `apps/lazoo-desktop/ui`. It rebuilds `dist`; commit that with the change.
3. Look at it in the real app. `?mock=1` in the dev server is fine for layout, not as proof that it works.
