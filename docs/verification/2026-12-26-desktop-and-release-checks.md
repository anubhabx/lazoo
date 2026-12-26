# Windows desktop and release checks, 26 December 2026

These checks used the combined Windows build based on #88, a disposable data
root and fresh WebView profiles. Screenshots show sample data. No live model
turn was submitted.

## Skills inventory (#69)

With 820 distinct skills and long descriptions, the CLI returned 1,292,047 bytes
and 820 unique names. The desktop listed all 820. Filtering for the final name
returned one result. The normal 1 MiB frame limit remained in force.

[Skills with an inventory larger than one frame](desktop-2026-12-26/skills-inventory.png)

## Plugin reads (#70)

A Codex fixture waited 60 seconds on the plugin list command. A concurrent
Claude Code profile returned its plugin in 294 ms. The Codex read returned
`LZ-EXTENSION-TIMEOUT` after 15.139 seconds. In the desktop, the error and
Retry appeared together. After the fixture recovered, Retry showed the plugin.

[Selected plugin profile](desktop-2026-12-26/plugin-profile.png)

## Settings width (#71)

At widths of 860, 1180 and 1440 pixels, Harnesses, Memory, Plugins and Skills
showed no horizontal overflow in the measured pages, cards, tabs and table
wrappers. Additional browser fixtures covered long roster and memory values.

[Narrow Memory panel](desktop-2026-12-26/narrow-memory.png)

## Chat archive (#72)

Archived one of two idle chats, restarted the desktop and searched for both a
matching and a nonmatching title. The restored chat returned to Recents and
remained there after a second restart.

[Searching the local archive](desktop-2026-12-26/archive.png)

## Motion and dithering (#73)

Pointer navigation took 160 ms. Keyboard navigation and reduced motion skipped
the transition. Only one route remained mounted. Both static dither masks
rendered in the release WebView. WebView2 also reported blocked inline styles
at startup, including a terminal scrollbar style. The app's content security
policy was unchanged. Vite still warns about a chunk over 500 kB.

[Keyboard-opened command palette](desktop-2026-12-26/command-palette.png)

## Changelog preparation (#74)

All three note tests passed. In disposable copies, Changie v1.27.0 prepared
v0.1.1 automatically and v0.2.0 on explicit request. Each run included all 18
pending entries. Verification accepted the matching version and rejected
v9.9.9. The working versions were unchanged.

## Windows candidate (#75)

The six staging tests passed. The unsigned installer built from the combined
application sources was 9,382,904 bytes. Its SHA-256 matched the build manifest
and the delivery copy. All four staged service binaries matched the build.
The compiled desktop reported schema 25.

The machine already had Lazoo installed. The install and uninstall check would
remove it, so that check remains for a clean runner. The staging command
correctly refused the unverified installer. No release was published.

## Desktop keyboard automation (#89)

The previous Windows test could send shortcuts to another application when
focus changed. The script now targets a WebView inside its own disposable
profile. The native checks still observe the search results, Inbox, launcher,
project settings, daemon schema, window captures and process cleanup.

Three consecutive runs of `pwsh -File scripts/acceptance/desktop-shell.ps1 -SkipBuild`
passed with separate profiles. The third used the freshly gate-built binaries.
Four malformed endpoint fixtures were rejected before connecting. The display used 100% text
scaling, so the optional 200% capture was not exercised.
