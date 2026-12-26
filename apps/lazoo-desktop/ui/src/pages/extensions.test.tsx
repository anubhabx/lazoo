import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { BridgeProvider, StoreProvider } from "../lib/context";
import type {
  PluginMutationResult,
  PluginPreview,
  PluginTargetOutcome,
  SkillInventoryEntry,
  SkillMutationResult,
} from "../lib/protocol";
import { Store, type SettingsSection } from "../lib/store";
import { createFakeBridge, type FakeBridge } from "../test/fakeBridge";
import {
  EXT_HOME,
  PREVIEW_ID,
  PROFILE_ID,
  inventoryEntry,
  librarySkill,
  personal,
  pluginList,
  pluginPreview,
  skillExposure,
  skillInfo,
  skillList,
  skillPreview,
  skillTargets,
} from "../test/extensionFixtures";
import { event, status } from "../test/fixtures";
import { SettingsPage } from "./Settings";

function mount(bridge: FakeBridge, section: SettingsSection, init = false) {
  const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
  store.navigate({ kind: "settings", section });
  const view = render(
    <StoreProvider value={store}>
      <BridgeProvider value={bridge}>
        <SettingsPage />
      </BridgeProvider>
    </StoreProvider>,
  );
  if (init) void store.init();
  return { store, ...view };
}

function skillOutcome(
  method: string,
  status: "applied" | "rolled-back" | "recovery-needed" = "applied",
): SkillMutationResult {
  return {
    revision: 8,
    outcome: {
      operationId: "11111111-0000-4000-8000-000000000000",
      kind: "skill",
      method,
      status,
      error:
        status === "applied"
          ? null
          : {
              code: "LZ-EXTENSION-IO",
              message: "extension filesystem operation failed",
            },
      backupDirectory: "C:\\Lazoo\\extensions\\operations\\abc",
      requiresProviderRestart: true,
    },
    library: [],
    exposures: [],
  };
}

function pluginOutcome(
  method: string,
  targets: PluginTargetOutcome[],
): PluginMutationResult {
  return {
    revision: 8,
    outcome: {
      operationId: "22222222-0000-4000-8000-000000000000",
      kind: "plugin",
      method,
      targets,
      sessionEffect: "Requires provider restart",
    },
  };
}

function skillBridge() {
  const bridge = createFakeBridge();
  bridge.on("system.status", status());
  bridge.on("skill.list", () => skillList());
  return bridge;
}

function pluginBridge() {
  const bridge = createFakeBridge();
  bridge.on("system.status", status());
  bridge.on("plugin.list", () => pluginList());
  bridge.on("provider.accounts.list", {
    version: 1,
    accounts: [
      {
        spec: {
          id: PROFILE_ID,
          provider: "codex",
          label: "Work",
          credentialKind: "native-profile",
        },
      },
    ],
    policies: [],
  });
  return bridge;
}

async function openAddDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Add skills" }));
  return screen.findByRole("dialog", { name: "Add skills" });
}

beforeEach(() => localStorage.clear());

describe("Skills page", () => {
  test("retries a failed inventory with paging enabled", async () => {
    const bridge = skillBridge();
    bridge.on("skill.list", () => {
      throw { code: "LZ-EXTENSION-IO", message: "Inventory interrupted." };
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    const retry = await screen.findByRole("button", {
      name: "Retry loading skills",
    });
    bridge.on("skill.list", () => skillList());
    await user.click(retry);
    await screen.findByRole("list", { name: "Library skills" });
    expect(bridge.callsTo("skill.list")).toEqual([
      { paged: true },
      { paged: true },
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a skill brought in from this computer has no update and removing it says it is the only copy", async () => {
    const user = userEvent.setup();
    const bridge = skillBridge();
    bridge.on(
      "skill.list",
      skillList({
        library: [librarySkill("code-review", { adopted: true })],
      }),
    );
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "More for code-review" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Update" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(
      await screen.findByText(/the library now holds its only copy/),
    ).toBeInTheDocument();
  });

  test("lists the library with its harness toggles and what else sees it", async () => {
    const bridge = skillBridge();
    const { container } = mount(bridge, "skills");
    const library = await screen.findByRole("list", { name: "Library skills" });
    const rows = within(library).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("code-review");
    expect(rows[0]).toHaveTextContent("Helps with code review.");
    expect(rows[0]).toHaveTextContent("acme/skills");
    expect(rows[0]).toHaveTextContent("0a1b2c3");
    expect(rows[1]).toHaveTextContent("write-tests");

    const pressed = (name: string) =>
      within(rows[0]!)
        .getByRole("button", { name })
        .getAttribute("aria-pressed");
    expect(pressed("Claude Code for code-review")).toBe("true");
    expect(pressed("Codex for code-review")).toBe("true");
    expect(pressed("OpenCode for code-review")).toBe("false");
    expect(rows[0]).toHaveTextContent(
      "Also visible to OpenCode through ~/.claude/skills",
    );

    // Skills Lazoo does not own are listed once per name, with where they are
    // only after the row is opened.
    const computer = screen.getByRole("list", {
      name: "Skills on this computer",
    });
    const group = within(computer).getAllByRole("listitem");
    expect(group).toHaveLength(1);
    expect(group[0]).toHaveTextContent("pdf-forms");
    expect(group[0]).toHaveTextContent("Claude, Codex");
    expect(group[0]).toHaveTextContent("2 separate copies");
    expect(group[0]).not.toHaveTextContent("duplicate");
    expect(group[0]).not.toHaveTextContent("real-dir");
    await userEvent.click(
      within(group[0]!).getByRole("button", { name: "Where pdf-forms is" }),
    );
    expect(group[0]).toHaveTextContent("real-dir");
    expect(group[0]).toHaveTextContent("~\\.codex\\skills\\pdf-forms");

    const results = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
    });
    expect(
      results.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      ),
    ).toEqual([]);
  });

  test("a harness toggle exposes or unexposes with the revision and the library's mode", async () => {
    const bridge = skillBridge();
    bridge.on("skill.expose", () => skillOutcome("skill.expose"));
    bridge.on("skill.unexpose", () => skillOutcome("skill.unexpose"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "OpenCode for code-review" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.expose")[0]).toEqual({
        name: "code-review",
        providers: ["opencode"],
        mode: "link",
        expectedRevision: 7,
      }),
    );
    expect(
      await screen.findByText(
        /Running sessions pick this up after they restart/,
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Codex for code-review" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.unexpose")[0]).toEqual({
        name: "code-review",
        paths: [skillExposure("code-review", "codex").path],
        expectedRevision: 7,
      }),
    );
  });

  test("an exposure keeps its copy mode when another harness is added", async () => {
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        exposures: [skillExposure("code-review", "codex", { mode: "copy" })],
      }),
    );
    bridge.on("skill.expose", () => skillOutcome("skill.expose"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", {
        name: "Claude Code for code-review",
      }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.expose")[0]).toMatchObject({ mode: "copy" }),
    );
  });

  test("a stale revision reloads the list and asks to try again", async () => {
    const bridge = skillBridge();
    bridge.fail("skill.expose", {
      code: "LZ-EXTENSION-STALE",
      message: "extension revision changed; refresh and preview again",
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "OpenCode for code-review" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "LZ-EXTENSION-STALE",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("try once more");
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
  });

  test("an interrupted journal pauses changes and names the paths", async () => {
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        pending: {
          operationId: "x",
          kind: "skill",
          journal: "C:\\Lazoo\\extensions\\operations\\abc\\journal.json",
        },
      }),
    );
    mount(bridge, "skills");
    const note = await screen.findByText("Changes are paused.");
    expect(note.closest(".ext-note")).toHaveTextContent(
      "C:\\Lazoo\\extensions\\operations\\abc\\journal.json",
    );
    expect(
      screen.getByRole("button", { name: "OpenCode for code-review" }),
    ).toBeDisabled();
  });

  test("a skill change event re-reads the library", async () => {
    const bridge = skillBridge();
    mount(bridge, "skills", true);
    await screen.findByRole("list", { name: "Library skills" });
    await waitFor(() => expect(bridge.subscribed.length).toBe(1));
    expect(bridge.callsTo("skill.list")).toHaveLength(1);
    bridge.emit(event(500, "extension.operation.started"));
    expect(
      await screen.findByText(/A change is in progress/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "OpenCode for code-review" }),
    ).toBeDisabled();
    bridge.emit(event(501, "extension.operation.finished"));
    bridge.emit(event(502, "skill.changed"));
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
    await waitFor(() =>
      expect(screen.queryByText(/A change is in progress/)).toBeNull(),
    );
  });

  test("Remove names what it deletes and asks before it calls", async () => {
    const bridge = skillBridge();
    bridge.on("skill.remove", () => skillOutcome("skill.remove"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "More for code-review" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Remove code-review",
    });
    expect(dialog).toHaveTextContent("Lazoo's library copy");
    expect(dialog).toHaveTextContent("~\\.claude\\skills\\code-review");
    expect(dialog).toHaveTextContent("The link in Codex");
    expect(bridge.callsTo("skill.remove")).toHaveLength(0);
    await user.click(
      within(dialog).getByRole("button", { name: "Remove skill" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.remove")[0]).toEqual({
        name: "code-review",
        expectedRevision: 7,
      }),
    );
  });

  test("Update previews old against new, then replaces", async () => {
    const bridge = skillBridge();
    bridge.on("skill.update.preview", () =>
      skillPreview(["code-review"], {
        updateName: "code-review",
        skills: [
          skillInfo("code-review", {
            checksum: "sha256:newer-checksum",
            fileCount: 5,
          }),
        ],
        resolvedRevision: "abcdef0123456789abcdef0123456789abcdef01",
      }),
    );
    bridge.on("skill.update", () => skillOutcome("skill.update"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "More for code-review" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Update" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Update code-review",
    });
    expect(bridge.callsTo("skill.update.preview")[0]).toEqual({
      name: "code-review",
    });
    await within(dialog).findByText("abcdef0");
    expect(dialog).toHaveTextContent("0a1b2c3");
    expect(dialog).toHaveTextContent("newer-checks");
    await user.click(within(dialog).getByRole("button", { name: "Update" }));
    await waitFor(() =>
      expect(bridge.callsTo("skill.update")[0]).toEqual({
        previewId: PREVIEW_ID,
        names: ["code-review"],
        providers: [],
        mode: "link",
        replace: true,
        expectedRevision: 7,
      }),
    );
  });

  test("adding skills previews the source, then installs exactly what was chosen", async () => {
    const bridge = skillBridge();
    bridge.on("skill.source.preview", () =>
      skillPreview(["pdf-forms", "api-design"], {
        skills: [
          skillInfo("pdf-forms"),
          skillInfo("api-design"),
          skillInfo("Bad Skill", {
            problems: ["name must be lowercase"],
          }),
        ],
      }),
    );
    bridge.on("skill.install", () => skillOutcome("skill.install"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAddDialog(user);
    await user.type(
      within(dialog).getByLabelText("Source"),
      "acme/more-skills",
    );
    await user.type(
      within(dialog).getByLabelText("Branch, tag or commit"),
      "v2",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Find skills" }),
    );
    await within(dialog).findByText("Skills found");
    expect(bridge.callsTo("skill.source.preview")[0]).toEqual({
      source: "acme/more-skills",
      sourceKind: "github",
      gitRef: "v2",
    });
    expect(dialog).toHaveTextContent("acme/more-skills");
    expect(dialog).toHaveTextContent("fedcba9");
    // A skill with problems is unchecked, disabled and explains why.
    expect(
      within(dialog).getByRole("checkbox", { name: /Bad Skill/ }),
    ).toBeDisabled();
    expect(dialog).toHaveTextContent("name must be lowercase");
    // Antigravity's unverified note shows once it is selected.
    expect(dialog).not.toHaveTextContent("Unverified");
    await user.click(
      within(dialog).getByRole("checkbox", { name: /Antigravity/ }),
    );
    expect(dialog).toHaveTextContent("Unverified");
    await user.click(within(dialog).getByRole("checkbox", { name: /Codex/ }));
    // Several installable skills: none is chosen for the user.
    expect(
      within(dialog).getByRole("checkbox", { name: /api-design/ }),
    ).not.toBeChecked();
    await user.click(
      within(dialog).getByRole("checkbox", { name: /pdf-forms/ }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Copy" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Install 1 skill" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.install")[0]).toEqual({
        previewId: PREVIEW_ID,
        names: ["pdf-forms"],
        providers: ["codex", "antigravity"],
        mode: "copy",
        replace: false,
        expectedRevision: 7,
      }),
    );
    expect(await within(dialog).findByText("Installed 1 skill.")).toBeTruthy();
    expect(dialog).toHaveTextContent(
      "Running sessions pick this up after they restart.",
    );
  });

  test("a differing library skill installs only with Replace ticked", async () => {
    const bridge = skillBridge();
    bridge.on("skill.source.preview", () =>
      skillPreview(["code-review", "write-tests"], {
        skills: [
          skillInfo("code-review", { checksum: "sha256:other" }),
          skillInfo("write-tests", {
            checksum: librarySkill("write-tests").checksum,
          }),
        ],
        conflicts: [
          {
            name: "code-review",
            scope: "library",
            kind: "conflict",
            replaceAllowed: true,
          },
          {
            name: "write-tests",
            scope: "library",
            kind: "duplicate",
            replaceAllowed: true,
          },
          {
            name: "code-review",
            scope: "harness",
            kind: "conflict",
            replaceAllowed: false,
            target: personal("opencode"),
            path: "C:\\Users\\dev\\.claude\\skills\\code-review",
            managed: false,
          },
        ],
      }),
    );
    bridge.on("skill.install", () => skillOutcome("skill.install"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAddDialog(user);
    await user.type(within(dialog).getByLabelText("Source"), "acme/skills");
    await user.click(
      within(dialog).getByRole("button", { name: "Find skills" }),
    );
    await within(dialog).findByText("Skills found");
    // The identical skill is skipped and cannot be chosen.
    expect(
      within(dialog).getByRole("checkbox", { name: /write-tests/ }),
    ).toBeDisabled();
    expect(dialog).toHaveTextContent("Already in your library and identical");
    const install = () =>
      within(dialog).getByRole("button", { name: "Install 1 skill" });
    await user.click(
      within(dialog).getByRole("checkbox", { name: /code-review/ }),
    );
    expect(install()).toBeDisabled();
    await user.click(
      within(dialog).getByRole("checkbox", { name: /^Replace/ }),
    );
    expect(install()).toBeEnabled();
    // An unmanaged copy a selected harness already sees blocks the install.
    await user.click(
      within(dialog).getByRole("checkbox", { name: /OpenCode/ }),
    );
    expect(install()).toBeDisabled();
    expect(dialog).toHaveTextContent("It blocks the install");
    await user.click(
      within(dialog).getByRole("checkbox", { name: /OpenCode/ }),
    );
    await user.click(install());
    await waitFor(() =>
      expect(bridge.callsTo("skill.install")[0]).toMatchObject({
        names: ["code-review"],
        providers: [],
        replace: true,
      }),
    );
  });

  test("a stale install returns to the source step with the source kept", async () => {
    const bridge = skillBridge();
    bridge.on("skill.source.preview", () => skillPreview(["pdf-forms"]));
    bridge.fail("skill.install", {
      code: "LZ-EXTENSION-DRIFT",
      message: "preview was created at a different revision",
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAddDialog(user);
    await user.type(within(dialog).getByLabelText("Source"), "acme/skills");
    await user.click(
      within(dialog).getByRole("button", { name: "Find skills" }),
    );
    await within(dialog).findByText("Skills found");
    await user.click(
      within(dialog).getByRole("button", { name: "Install 1 skill" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "LZ-EXTENSION-DRIFT",
    );
    expect(within(dialog).getByLabelText("Source")).toHaveValue("acme/skills");
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
  });

  test("an expired preview returns to the source step", async () => {
    const bridge = skillBridge();
    bridge.on("skill.source.preview", () => skillPreview(["pdf-forms"]));
    bridge.fail("skill.install", {
      code: "LZ-EXTENSION-PREVIEW-EXPIRED",
      message: "preview is missing, consumed or expired; preview again",
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAddDialog(user);
    await user.type(within(dialog).getByLabelText("Source"), "acme/skills");
    await user.click(
      within(dialog).getByRole("button", { name: "Find skills" }),
    );
    await within(dialog).findByText("Skills found");
    await user.click(
      within(dialog).getByRole("button", { name: "Install 1 skill" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The preview expired",
    );
    expect(within(dialog).getByLabelText("Source")).toHaveValue("acme/skills");
  });

  test("a rolled-back install is not shown as success", async () => {
    const bridge = skillBridge();
    bridge.on("skill.source.preview", () => skillPreview(["pdf-forms"]));
    bridge.on("skill.install", () =>
      skillOutcome("skill.install", "rolled-back"),
    );
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAddDialog(user);
    await user.type(within(dialog).getByLabelText("Source"), "acme/skills");
    await user.click(
      within(dialog).getByRole("button", { name: "Find skills" }),
    );
    await within(dialog).findByText("Skills found");
    await user.click(
      within(dialog).getByRole("button", { name: "Install 1 skill" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Rolled back. Nothing was changed.",
    );
    expect(dialog).not.toHaveTextContent("Installed 1 skill");
  });

  test("a folder source is picked in Explorer", async () => {
    const bridge = skillBridge();
    bridge.pickFolder = vi.fn(async () => "C:\\skills\\pdf-forms");
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAddDialog(user);
    // Only a folder source has a picker.
    expect(
      within(dialog).queryByRole("button", { name: "Browse…" }),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Folder" }));
    await user.click(within(dialog).getByRole("button", { name: "Browse…" }));
    expect(bridge.pickFolder).toHaveBeenCalledWith(
      "Choose a skill folder",
      undefined,
    );
    await waitFor(() =>
      expect(within(dialog).getByLabelText("Source")).toHaveValue(
        "C:\\skills\\pdf-forms",
      ),
    );
  });

  test("the command palette's Add skills opens the dialog", async () => {
    const bridge = skillBridge();
    const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
    store.openExtensionDialog("add-skills");
    render(
      <StoreProvider value={store}>
        <BridgeProvider value={bridge}>
          <SettingsPage />
        </BridgeProvider>
      </StoreProvider>,
    );
    expect(
      await screen.findByRole("dialog", { name: "Add skills" }),
    ).toBeInTheDocument();
    expect(store.getSnapshot().extensionIntent).toBeNull();
  });
});

const AGENTS = `${EXT_HOME}\\.agents\\skills`;
const CLAUDE = `${EXT_HOME}\\.claude\\skills`;

/** One harness's view of `name` in `root`; a different `real` root makes it a link. */
function place(
  name: string,
  provider: string,
  root: string,
  real = root,
  overrides: Partial<SkillInventoryEntry> = {},
) {
  return inventoryEntry(name, provider, {
    path: `${root}\\${name}`,
    canonicalPath: `${real}\\${name}`,
    kind: root === real ? "real-dir" : "link",
    ...overrides,
  });
}

function computerBridge(inventory: SkillInventoryEntry[]) {
  const bridge = createFakeBridge();
  bridge.on("system.status", status());
  bridge.on("skill.list", () =>
    skillList({ library: [], exposures: [], inventory }),
  );
  return bridge;
}

const adoptOutcome = (params: unknown): SkillMutationResult => ({
  ...skillOutcome("skill.adopt"),
  revision: (params as { expectedRevision: number }).expectedRevision + 1,
});

async function openAdopt(
  user: ReturnType<typeof userEvent.setup>,
  button = "Bring all into library",
) {
  await user.click(await screen.findByRole("button", { name: button }));
  return screen.findByRole("dialog", { name: "Bring skills into the library" });
}

describe("Skills on this computer", () => {
  test("one folder reported with either slash is counted once", async () => {
    const user = userEvent.setup();
    const bridge = computerBridge([
      place("alpha", "claude-code", CLAUDE),
      place("alpha", "opencode", CLAUDE.replaceAll("\\", "/")),
    ]);
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "Bring all into library" }),
    );
    expect(
      await screen.findByText("1 skill. 1 folder becomes a link."),
    ).toBeInTheDocument();
  });

  test("links to one folder are one copy and are never called duplicates", async () => {
    const user = userEvent.setup();
    mount(
      computerBridge([
        place("alpha", "codex", AGENTS),
        place("alpha", "github-copilot", AGENTS),
        place("alpha", "claude-code", CLAUDE, AGENTS),
        place("alpha", "opencode", CLAUDE, AGENTS),
        place("beta", "claude-code", CLAUDE),
        place("beta", "codex", AGENTS),
        place("gamma", "codex", AGENTS, AGENTS, { duplicate: true }),
      ]),
      "skills",
    );
    const list = await screen.findByRole("list", {
      name: "Skills on this computer",
    });
    const [alpha, beta, gamma] = within(list).getAllByRole("listitem");
    expect(alpha).toHaveTextContent("Claude, Codex, Copilot, OpenCode");
    expect(alpha).not.toHaveTextContent(/cop(y|ies)/);
    expect(beta).toHaveTextContent("2 separate copies");
    expect(list).not.toHaveTextContent(/duplicate/i);
    expect(gamma).not.toHaveTextContent(/cop(y|ies)/);
    expect(
      screen.getByText("3 skills. 1 has separate copies."),
    ).toBeInTheDocument();

    // Paths show only when a row is opened.
    const toggle = within(alpha!).getByRole("button", {
      name: "Where alpha is",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(alpha).not.toHaveTextContent(".agents");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(alpha).toHaveTextContent("~\\.agents\\skills\\alpha");
    expect(alpha).toHaveTextContent("~\\.claude\\skills\\alpha");
    expect(alpha).toHaveTextContent("link");
  });

  test("the filter narrows the lists and the count line follows it", async () => {
    const user = userEvent.setup();
    const names = ["pdf-forms", "api-design", "debugging", "sql-tuning"];
    mount(
      computerBridge([
        ...names.map((name) => place(name, "codex", AGENTS)),
        place("pdf-forms", "claude-code", CLAUDE, CLAUDE, {
          checksum: "sha256:other",
        }),
        ...["a", "b", "c", "d"].map((name) =>
          place(`tool-${name}`, "codex", AGENTS),
        ),
      ]),
      "skills",
    );
    expect(
      await screen.findByText(
        "8 skills. 1 has separate copies, 1 of those differs.",
      ),
    ).toBeInTheDocument();
    await user.type(
      screen.getByRole("searchbox", { name: "Filter skills" }),
      "FORMS",
    );
    expect(
      await screen.findByText(
        "1 skill. 1 has separate copies, 1 of those differs.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Bring 1 shown into library" }),
    ).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "no such skill");
    expect(await screen.findByText("No skills match.")).toBeInTheDocument();
  });

  test("the filter box stays while a filter is active, even when the list shrinks below eight", async () => {
    const eight = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) =>
      place(`tool-${name}`, "codex", AGENTS),
    );
    const bridge = computerBridge(eight);
    const user = userEvent.setup();
    mount(bridge, "skills", true);
    await user.type(
      await screen.findByRole("searchbox", { name: "Filter skills" }),
      "tool-a",
    );
    await waitFor(() => expect(bridge.subscribed.length).toBe(1));
    bridge.on("skill.list", () =>
      skillList({ library: [], exposures: [], inventory: eight.slice(0, 7) }),
    );
    bridge.emit(event(502, "skill.changed"));
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
    expect(
      screen.getByRole("searchbox", { name: "Filter skills" }),
    ).toHaveValue("tool-a");
  });

  test("Bring all sends every skill, keeping the newest of the copies that differ", async () => {
    const bridge = computerBridge([
      place("delta", "codex", AGENTS, AGENTS, {
        checksum: "sha256:delta-old",
        modifiedAt: "2026-08-01T00:00:00.000Z",
        fileCount: 2,
        bytes: 2048,
      }),
      place("delta", "claude-code", CLAUDE, CLAUDE, {
        checksum: "sha256:delta-new",
        modifiedAt: "2026-11-20T00:00:00.000Z",
        fileCount: 4,
        bytes: 8192,
      }),
      place("epsilon", "codex", AGENTS),
      place("epsilon", "claude-code", CLAUDE, AGENTS),
      place("gamma", "codex", AGENTS),
    ]);
    bridge.on("skill.adopt", adoptOutcome);
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    expect(dialog).toHaveTextContent(
      "Lazoo keeps one copy of each skill in its library. Every folder that has the skill now becomes a link to that copy, so every harness keeps seeing it.",
    );
    expect(dialog).toHaveTextContent("3 skills.");
    expect(dialog).toHaveTextContent("5 folders become links.");
    expect(dialog).toHaveTextContent("moved to a backup folder, not deleted");

    // Only the skill whose copies differ asks which to keep.
    const group = within(dialog).getByRole("radiogroup", {
      name: /Which copy of delta to keep/,
    });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(group).toHaveTextContent("~\\.agents\\skills\\delta");
    expect(group).toHaveTextContent("2 files");
    expect(group).toHaveTextContent("4 files");
    expect(group).toHaveTextContent("8.0 KiB");
    expect(radios[1]).toBeChecked();
    expect(within(dialog).getAllByRole("radiogroup")).toHaveLength(1);

    await user.click(
      within(dialog).getByRole("button", { name: "Bring 3 into library" }),
    );
    await waitFor(() => expect(bridge.callsTo("skill.adopt")).toHaveLength(1));
    expect(bridge.callsTo("skill.adopt")[0]).toEqual({
      items: [
        {
          name: "delta",
          path: `${CLAUDE}\\delta`,
          checksum: "sha256:delta-new",
          // The copy that is not kept is named, so the daemon knows it was seen.
          seen: ["sha256:delta-old", "sha256:delta-new"],
        },
        {
          name: "epsilon",
          path: `${AGENTS}\\epsilon`,
          checksum: skillInfo("epsilon").checksum,
          seen: [skillInfo("epsilon").checksum],
        },
        {
          name: "gamma",
          path: `${AGENTS}\\gamma`,
          checksum: skillInfo("gamma").checksum,
          seen: [skillInfo("gamma").checksum],
        },
      ],
      expectedRevision: 7,
    });
    expect(
      await within(dialog).findByText("Brought 3 skills into the library."),
    ).toBeInTheDocument();
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
  });

  test("a chosen skill and a chosen copy are what is sent", async () => {
    const bridge = computerBridge([
      place("delta", "codex", AGENTS, AGENTS, {
        checksum: "sha256:delta-old",
        modifiedAt: "2026-08-01T00:00:00.000Z",
      }),
      place("delta", "claude-code", CLAUDE, CLAUDE, {
        checksum: "sha256:delta-new",
        modifiedAt: "2026-11-20T00:00:00.000Z",
      }),
      place("epsilon", "codex", AGENTS),
      place("gamma", "codex", AGENTS),
    ]);
    bridge.on("skill.adopt", adoptOutcome);
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("checkbox", { name: "Select delta" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Select gamma" }));
    const dialog = await openAdopt(user, "Bring 2 into library");
    await user.click(within(dialog).getAllByRole("radio")[0]!);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 2 into library" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.adopt")[0]).toEqual({
        items: [
          {
            name: "delta",
            path: `${AGENTS}\\delta`,
            checksum: "sha256:delta-old",
            seen: ["sha256:delta-old", "sha256:delta-new"],
          },
          {
            name: "gamma",
            path: `${AGENTS}\\gamma`,
            checksum: skillInfo("gamma").checksum,
            seen: [skillInfo("gamma").checksum],
          },
        ],
        expectedRevision: 7,
      }),
    );
  });

  test("copies changed in the same second are told apart by the millisecond, and a tie goes to the lower path", async () => {
    const bridge = computerBridge([
      place("delta", "codex", AGENTS, AGENTS, {
        checksum: "sha256:delta-early",
        modifiedAt: "2026-12-17T10:00:00.100Z",
      }),
      place("delta", "claude-code", CLAUDE, CLAUDE, {
        checksum: "sha256:delta-late",
        modifiedAt: "2026-12-17T10:00:00.900Z",
      }),
      // Listed with the higher path first: the lower one still wins.
      place("tied", "claude-code", CLAUDE, CLAUDE, {
        checksum: "sha256:tied-claude",
        modifiedAt: "2026-12-17T10:00:00.500Z",
      }),
      place("tied", "codex", AGENTS, AGENTS, {
        checksum: "sha256:tied-agents",
        modifiedAt: "2026-12-17T10:00:00.500Z",
      }),
    ]);
    bridge.on("skill.adopt", adoptOutcome);
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 2 into library" }),
    );
    await waitFor(() => expect(bridge.callsTo("skill.adopt")).toHaveLength(1));
    const { items } = bridge.callsTo("skill.adopt")[0] as {
      items: { name: string; path: string }[];
    };
    expect(items.map((item) => [item.name, item.path])).toEqual([
      ["delta", `${CLAUDE}\\delta`],
      ["tied", `${AGENTS}\\tied`],
    ]);
  });

  test("an alias inside a collection is not counted as a folder that becomes a link", async () => {
    const user = userEvent.setup();
    mount(
      computerBridge([
        place("alpha", "codex", AGENTS),
        place("alpha", "codex", `${AGENTS}\\repo\\skills`, AGENTS, {
          origin: "collection",
          adoptable: false,
        }),
      ]),
      "skills",
    );
    const dialog = await openAdopt(user);
    expect(dialog).toHaveTextContent("1 skill. 1 folder becomes a link.");
  });

  test("skills the harness manages are collapsed and cannot be chosen", async () => {
    const user = userEvent.setup();
    mount(
      computerBridge([
        place("mine", "codex", AGENTS),
        place(
          "imagegen",
          "codex",
          `${EXT_HOME}\\.codex\\skills\\.system`,
          undefined,
          {
            origin: "harness",
            adoptable: false,
          },
        ),
        place(
          "doc-coauthoring",
          "claude-code",
          `${CLAUDE}\\synced`,
          undefined,
          {
            origin: "synced",
            adoptable: false,
          },
        ),
        place("nested", "codex", `${AGENTS}\\repo\\skills`, undefined, {
          origin: "collection",
          adoptable: false,
        }),
      ]),
      "skills",
    );
    const group = await screen.findByRole("button", {
      name: /Managed by the harness/,
    });
    expect(group).toHaveTextContent("(3)");
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("imagegen")).toBeNull();
    expect(screen.getByText("4 skills.")).toBeInTheDocument();
    await user.click(group);
    expect(group).toHaveAttribute("aria-expanded", "true");
    const managed = screen.getByRole("list", {
      name: "Skills managed by the harness",
    });
    expect(within(managed).getAllByRole("listitem")).toHaveLength(3);
    expect(managed).toHaveTextContent("Built in");
    expect(managed).toHaveTextContent("Synced from your account");
    expect(managed).toHaveTextContent("Inside a linked repository");
    expect(screen.getByText(/so they stay where they are/)).toBeInTheDocument();
    expect(within(managed).queryByRole("checkbox")).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "Select mine" }),
    ).toBeInTheDocument();
    // Bring all leaves them out.
    const dialog = await openAdopt(user);
    expect(dialog).toHaveTextContent("1 skill.");
  });

  test("with no adoptable flag from the daemon nothing is offered", async () => {
    mount(
      computerBridge([
        place("alpha", "codex", AGENTS, AGENTS, { adoptable: undefined }),
      ]),
      "skills",
    );
    const list = await screen.findByRole("list", {
      name: "Skills on this computer",
    });
    expect(list).toHaveTextContent("alpha");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /into library/ })).toBeNull();
  });

  test("a stale revision reloads and asks to try again", async () => {
    const bridge = computerBridge([place("alpha", "codex", AGENTS)]);
    bridge.fail("skill.adopt", {
      code: "LZ-EXTENSION-STALE",
      message: "extension revision changed; refresh and preview again",
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 1 into library" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("LZ-EXTENSION-STALE");
    expect(alert).toHaveTextContent("try once more");
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
  });

  test("more than 256 skills go in sequential calls on the new revision and stop at a failure", async () => {
    const inventory = Array.from({ length: 300 }, (_, index) =>
      place(`skill-${String(index).padStart(3, "0")}`, "codex", AGENTS),
    );
    const bridge = computerBridge(inventory);
    bridge.on("skill.adopt", adoptOutcome);
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 300 into library" }),
    );
    expect(
      await within(dialog).findByText("Brought 300 skills into the library."),
    ).toBeInTheDocument();
    const calls = bridge.callsTo("skill.adopt") as {
      items: { name: string }[];
      expectedRevision: number;
    }[];
    expect(calls.map((call) => call.items.length)).toEqual([256, 44]);
    expect(calls.map((call) => call.expectedRevision)).toEqual([7, 8]);
    expect(calls[1]!.items[0]!.name).toBe("skill-256");
  });

  test("a failure in a later call stops the rest and says how many went in", async () => {
    const inventory = Array.from({ length: 300 }, (_, index) =>
      place(`skill-${String(index).padStart(3, "0")}`, "codex", AGENTS),
    );
    const bridge = computerBridge(inventory);
    let count = 0;
    bridge.on("skill.adopt", (params: unknown) => {
      count += 1;
      if (count === 2)
        throw {
          code: "LZ-EXTENSION-IO",
          message: "extension filesystem operation failed",
        };
      return adoptOutcome(params);
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 300 into library" }),
    );
    expect(
      await within(dialog).findByText(
        "256 of 300 were brought in before it stopped.",
      ),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("LZ-EXTENSION-IO");
    expect(bridge.callsTo("skill.adopt")).toHaveLength(2);
  });

  test("the folders of originals that were set aside are listed after a successful run", async () => {
    const bridge = computerBridge([place("alpha", "codex", AGENTS)]);
    bridge.on("skill.adopt", (params: unknown) => ({
      ...adoptOutcome(params),
      outcome: {
        ...adoptOutcome(params).outcome,
        keptBackups: ["\\\\?\\C:\\Lazoo\\backup\\alpha"],
      },
    }));
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 1 into library" }),
    );
    expect(
      await within(dialog).findByText("Brought 1 skill into the library."),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("set aside, not deleted");
    expect(within(dialog).getByText("C:\\Lazoo\\backup\\alpha")).toBeVisible();
  });

  test("the folders set aside by earlier batches are still listed when a later batch stops", async () => {
    const bridge = computerBridge(
      Array.from({ length: 300 }, (_, index) =>
        place(`skill-${String(index).padStart(3, "0")}`, "codex", AGENTS),
      ),
    );
    let count = 0;
    bridge.on("skill.adopt", (params: unknown) => {
      count += 1;
      if (count === 2)
        throw {
          code: "LZ-EXTENSION-IO",
          message: "extension filesystem operation failed",
        };
      return {
        ...adoptOutcome(params),
        outcome: {
          ...adoptOutcome(params).outcome,
          keptBackups: ["C:\\Lazoo\\backup\\skill-000"],
        },
      };
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 300 into library" }),
    );
    expect(
      await within(dialog).findByText(
        "256 of 300 were brought in before it stopped.",
      ),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("LZ-EXTENSION-IO");
    expect(
      within(dialog).getByText("C:\\Lazoo\\backup\\skill-000"),
    ).toBeVisible();
  });

  test("Escape and the backdrop do not close the dialog while a batch is running", async () => {
    const bridge = computerBridge([place("alpha", "codex", AGENTS)]);
    let release: () => void = () => undefined;
    bridge.on(
      "skill.adopt",
      (params: unknown) =>
        new Promise((resolve) => {
          release = () => resolve(adoptOutcome(params));
        }),
    );
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 1 into library" }),
    );
    await within(dialog).findByText(/Bringing in 0 of 1/);
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "Bring skills into the library" }),
    ).toBeInTheDocument();
    release();
    expect(
      await within(dialog).findByText("Brought 1 skill into the library."),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bring skills into the library" }),
      ).not.toBeInTheDocument(),
    );
  });

  test("a rolled-back adoption is not shown as success", async () => {
    const bridge = computerBridge([place("alpha", "codex", AGENTS)]);
    bridge.on("skill.adopt", () => skillOutcome("skill.adopt", "rolled-back"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    const dialog = await openAdopt(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Bring 1 into library" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Rolled back. Nothing was changed.",
    );
    expect(dialog).not.toHaveTextContent("Brought 1 skill");
  });
});

describe("Library skills in shared folders", () => {
  const shared = () =>
    skillList({
      library: [librarySkill("shared-skill"), librarySkill("other-skill")],
      exposures: [
        skillExposure("shared-skill", "codex", {
          path: `${AGENTS}\\shared-skill`,
          shared: true,
        }),
      ],
      inventory: [
        place("shared-skill", "codex", AGENTS, `${EXT_HOME}\\lib`, {
          managed: true,
          alsoVisibleTo: [personal("github-copilot")],
        }),
        place("shared-skill", "github-copilot", AGENTS, `${EXT_HOME}\\lib`, {
          managed: true,
          alsoVisibleTo: [personal("codex")],
        }),
      ],
    });

  test("a shared harness is on, cannot be switched alone and names the folder", async () => {
    const bridge = skillBridge();
    bridge.on("skill.list", () => shared());
    bridge.on("skill.unexpose", () => skillOutcome("skill.unexpose"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    const copilot = await screen.findByRole("button", {
      name: "GitHub Copilot for shared-skill",
    });
    const codex = screen.getByRole("button", {
      name: "Codex for shared-skill",
    });
    for (const toggle of [codex, copilot]) {
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect(toggle).toHaveAttribute("aria-disabled", "true");
      expect(toggle).toHaveAttribute(
        "title",
        expect.stringContaining(
          "~/.agents/skills, which Codex and GitHub Copilot all read",
        ),
      );
    }
    await user.click(copilot);
    await user.click(codex);
    expect(bridge.callsTo("skill.unexpose")).toHaveLength(0);
    // The other harnesses still switch alone, and "Also visible to" does not repeat it.
    expect(
      screen.getByRole("button", { name: "Claude Code for shared-skill" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/Also visible to/)).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "More for shared-skill" }),
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from shared folder" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove shared-skill from the shared folder",
    });
    expect(dialog).toHaveTextContent("Codex");
    expect(dialog).toHaveTextContent("GitHub Copilot");
    expect(bridge.callsTo("skill.unexpose")).toHaveLength(0);
    await user.click(
      within(dialog).getByRole("button", { name: "Remove from shared folder" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.unexpose")[0]).toEqual({
        name: "shared-skill",
        paths: [`${AGENTS}\\shared-skill`],
        expectedRevision: 7,
      }),
    );
  });

  test("removing a shared link names only its own readers and leaves the harness's own link", async () => {
    // Adopted from ~/.agents/skills and from Codex's own folder; Codex owns both links.
    const own = `${EXT_HOME}\\.codex\\skills\\both`;
    const lib = `${EXT_HOME}\\lib`;
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        library: [librarySkill("both")],
        exposures: [
          skillExposure("both", "codex", {
            path: `${AGENTS}\\both`,
            shared: true,
          }),
          skillExposure("both", "codex", { path: own }),
        ],
        inventory: [
          place("both", "codex", AGENTS, lib, { managed: true }),
          place("both", "github-copilot", AGENTS, lib, { managed: true }),
          place("both", "codex", `${EXT_HOME}\\.codex\\skills`, lib, {
            managed: true,
            alsoVisibleTo: [personal("claude-code")],
          }),
        ],
      }),
    );
    bridge.on("skill.unexpose", () => skillOutcome("skill.unexpose"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "More for both" }),
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from shared folder" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove both from the shared folder",
    });
    expect(dialog).not.toHaveTextContent("Claude Code");
    await user.click(
      within(dialog).getByRole("button", { name: "Remove from shared folder" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.unexpose")[0]).toMatchObject({
        paths: [`${AGENTS}\\both`],
      }),
    );
    // Codex's own switch controls only its own link.
    await user.click(
      await screen.findByRole("button", { name: "Codex for both" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.unexpose")[1]).toMatchObject({
        paths: [own],
      }),
    );
  });

  test("a harness that reads another harness's link shows as on, and only the owner's switch removes it", async () => {
    const lib = `${EXT_HOME}\\lib`;
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        library: [librarySkill("alpha")],
        // Claude's own skills folder is the one its link sits in.
        targets: skillTargets().map((target) =>
          target.target.provider === "claude-code"
            ? { ...target, exposureDirectory: CLAUDE }
            : target,
        ),
        exposures: [
          skillExposure("alpha", "claude-code", {
            path: `${CLAUDE}\\alpha`,
            shared: true,
          }),
        ],
        inventory: [
          place("alpha", "claude-code", CLAUDE, lib, { managed: true }),
          place("alpha", "opencode", CLAUDE, lib, { managed: true }),
        ],
      }),
    );
    bridge.on("skill.expose", () => skillOutcome("skill.expose"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    const claude = await screen.findByRole("button", {
      name: "Claude Code for alpha",
    });
    const opencode = screen.getByRole("button", { name: "OpenCode for alpha" });
    // Claude's own switch still works; OpenCode is on through Claude's link.
    expect(claude).toHaveAttribute("aria-pressed", "true");
    expect(claude).not.toHaveAttribute("aria-disabled");
    expect(opencode).toHaveAttribute("aria-pressed", "true");
    expect(opencode).toHaveAttribute("aria-disabled", "true");
    expect(opencode).toHaveAttribute(
      "title",
      expect.stringContaining("Turn Claude Code off"),
    );
    await user.click(opencode);
    expect(bridge.callsTo("skill.expose")).toHaveLength(0);
    // Nothing in the menu removes a link another harness's switch owns.
    await user.click(screen.getByRole("button", { name: "More for alpha" }));
    expect(
      screen.queryByRole("menuitem", { name: /Remove from/ }),
    ).not.toBeInTheDocument();
  });

  test("every shared folder a skill is linked in has its own removal, naming only its readers", async () => {
    const lib = `${EXT_HOME}\\lib`;
    const gemini = `${EXT_HOME}\\.gemini\\skills`;
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        library: [librarySkill("wide")],
        exposures: [
          skillExposure("wide", "codex", {
            path: `${AGENTS}\\wide`,
            shared: true,
          }),
          skillExposure("wide", "antigravity", {
            path: `${gemini}\\wide`,
            shared: true,
          }),
        ],
        inventory: [
          place("wide", "codex", AGENTS, lib, { managed: true }),
          place("wide", "github-copilot", AGENTS, lib, { managed: true }),
          place("wide", "antigravity", gemini, lib, { managed: true }),
        ],
      }),
    );
    bridge.on("skill.unexpose", () => skillOutcome("skill.unexpose"));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("button", { name: "More for wide" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Remove from ~/.agents/skills" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from ~/.gemini/skills" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove wide from the shared folder",
    });
    expect(dialog).toHaveTextContent("Antigravity");
    expect(dialog).not.toHaveTextContent("Codex");
    await user.click(
      within(dialog).getByRole("button", { name: "Remove from shared folder" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("skill.unexpose")[0]).toMatchObject({
        name: "wide",
        paths: [`${gemini}\\wide`],
      }),
    );
  });

  test("Show in turns a harness on for each chosen skill with the fresh revision", async () => {
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        library: ["a-skill", "b-skill", "c-skill"].map((name) =>
          librarySkill(name),
        ),
        exposures: [],
        inventory: [],
      }),
    );
    bridge.on("skill.expose", (params: unknown) => ({
      ...skillOutcome("skill.expose"),
      revision: (params as { expectedRevision: number }).expectedRevision + 1,
    }));
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(
      await screen.findByRole("checkbox", { name: "Select a-skill" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Select c-skill" }));
    await user.click(
      screen.getByRole("button", { name: "Show selected in Codex" }),
    );
    expect(
      await screen.findByText("Showed 2 skills in Codex."),
    ).toBeInTheDocument();
    expect(bridge.callsTo("skill.expose")).toEqual([
      {
        name: "a-skill",
        providers: ["codex"],
        mode: "link",
        expectedRevision: 7,
      },
      {
        name: "c-skill",
        providers: ["codex"],
        mode: "link",
        expectedRevision: 8,
      },
    ]);
  });

  test("Show in stops at the first failure and counts what was done", async () => {
    const bridge = skillBridge();
    bridge.on("skill.list", () =>
      skillList({
        library: ["a-skill", "b-skill", "c-skill"].map((name) =>
          librarySkill(name),
        ),
        exposures: [],
        inventory: [],
      }),
    );
    let count = 0;
    bridge.on("skill.expose", (params: unknown) => {
      count += 1;
      if (count === 2)
        throw {
          code: "LZ-EXTENSION-IO",
          message: "extension filesystem operation failed",
        };
      return {
        ...skillOutcome("skill.expose"),
        revision: (params as { expectedRevision: number }).expectedRevision + 1,
      };
    });
    const user = userEvent.setup();
    mount(bridge, "skills");
    await user.click(await screen.findByRole("button", { name: "Select all" }));
    await user.click(
      screen.getByRole("button", { name: "Show selected in OpenCode" }),
    );
    expect(
      await screen.findByText("Showed 1 of 3 in OpenCode before it stopped."),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("LZ-EXTENSION-IO");
    expect(bridge.callsTo("skill.expose")).toHaveLength(2);
    // The one that went in is read back without waiting for an event.
    await waitFor(() => expect(bridge.callsTo("skill.list")).toHaveLength(2));
  });
});

describe("Plugins page", () => {
  test("an unanswered profile never holds up another tab or replaces its result", async () => {
    const bridge = pluginBridge();
    let finish!: (result: ReturnType<typeof pluginList>) => void;
    const slow = new Promise<ReturnType<typeof pluginList>>((resolve) => {
      finish = resolve;
    });
    const user = userEvent.setup();
    bridge.on("plugin.list", (params: unknown) => {
      const { target } = params as { target: { provider: string } };
      if (target.provider === "claude-code") return slow;
      const { targets } = pluginList();
      return pluginList({
        availableTargets: targets.map((entry) => entry.target),
        targets: targets.filter(
          (entry) =>
            entry.target.provider === target.provider &&
            !entry.target.accountId,
        ),
      });
    });
    mount(bridge, "plugins");
    await screen.findByText(/Reading plugins for Claude Code/);
    await user.click(screen.getByRole("tab", { name: /Codex/ }));
    await screen.findByText("notes");
    finish(
      pluginList({
        targets: pluginList().targets.filter(
          (entry) => entry.target.provider === "claude-code",
        ),
      }),
    );
    await screen.findByLabelText("Profile");
    expect(screen.queryByText("superpowers")).toBeNull();
    expect(bridge.callsTo("plugin.list")).toEqual([
      { target: { provider: "claude-code" } },
      { target: { provider: "codex" } },
    ]);
  });

  test("a failed plugin read can be retried without leaving the page", async () => {
    const bridge = pluginBridge();
    bridge.fail("plugin.list", {
      code: "LZ-EXTENSION-TIMEOUT",
      message: "Discovery timed out.",
    });
    const user = userEvent.setup();
    mount(bridge, "plugins");
    const status = await screen.findByRole("region", {
      name: "Harness status",
    });
    expect(within(status).getByRole("alert")).toHaveTextContent(
      "Discovery timed out.",
    );
    const retry = within(status).getByRole("button", {
      name: "Retry loading plugins",
    });
    bridge.on("plugin.list", () => pluginList());
    await user.click(retry);
    await screen.findByRole("list", { name: "Installed plugins" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("shows each harness's capability, and a Switch only where it can toggle", async () => {
    const bridge = pluginBridge();
    const user = userEvent.setup();
    const { container } = mount(bridge, "plugins");
    const claude = await screen.findByRole("list", {
      name: "Installed plugins",
    });
    expect(screen.getByRole("tab", { name: /Claude Code/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const capability = screen.getByLabelText("Capabilities");
    expect(capability).toHaveTextContent("Native");
    expect(capability).toHaveTextContent("turn on and off");
    expect(capability).toHaveTextContent("user scope only");
    expect(capability).toHaveTextContent(
      "New plugins load when a session restarts.",
    );
    expect(
      within(claude).getByRole("switch", { name: "Disable superpowers" }),
    ).toBeInTheDocument();
    expect(within(claude).getByText("@acme-market")).toBeInTheDocument();
    expect(within(claude).getByText("1.4.0")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Codex/ }));
    const codex = await screen.findByRole("list", {
      name: "Installed plugins",
    });
    expect(screen.queryByRole("switch")).toBeNull();
    const state = within(codex).getByText("Enabled");
    expect(state).toHaveAttribute(
      "title",
      expect.stringContaining("enable/disable unsupported"),
    );
    expect(screen.getByLabelText("Capabilities")).toHaveTextContent(
      "enable/disable unsupported",
    );

    await user.click(screen.getByRole("tab", { name: /OpenCode/ }));
    expect(screen.getByLabelText("Capabilities")).toHaveTextContent(
      "Translated with documented limitations",
    );
    expect(screen.getByLabelText("Capabilities")).toHaveTextContent(
      "npm modules only",
    );
    // No marketplace management for OpenCode.
    expect(screen.queryByRole("region", { name: "Marketplaces" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: /Antigravity/ }));
    expect(
      await screen.findByText("Antigravity was not detected on this computer."),
    ).toBeInTheDocument();
    const status = within(
      screen.getByRole("region", { name: "Harness status" }),
    );
    expect(status.getByRole("alert")).toHaveTextContent(
      "LZ-EXTENSION-NOT-DETECTED",
    );
    expect(
      status.getByRole("button", { name: "Retry loading plugins" }),
    ).toBeInTheDocument();

    const results = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
    });
    expect(
      results.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      ),
    ).toEqual([]);
  });

  test("a harness with profiles offers Personal and each profile", async () => {
    const bridge = pluginBridge();
    const user = userEvent.setup();
    mount(bridge, "plugins");
    await user.click(await screen.findByRole("tab", { name: /Codex/ }));
    const select = await screen.findByLabelText("Profile");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Personal", "Work"]);
    await user.selectOptions(select, "Work");
    expect(
      await screen.findByText("No plugins installed in Codex."),
    ).toBeInTheDocument();
  });

  test("turning a plugin off previews, applies in one step, and reports in a toast", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.preview", (params: unknown) =>
      pluginPreview(params as PluginPreview["request"]),
    );
    bridge.on("plugin.disable", () =>
      pluginOutcome("plugin.disable", [
        {
          target: personal("claude-code"),
          status: "applied",
          error: null,
          observed: null,
          rollbackStatus: "not-needed",
        },
      ]),
    );
    const user = userEvent.setup();
    const { store } = mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("switch", { name: "Disable superpowers" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("plugin.disable")[0]).toEqual({
        previewId: PREVIEW_ID,
        expectedRevision: 7,
      }),
    );
    expect(bridge.callsTo("plugin.preview")[0]).toEqual({
      action: "disable",
      targets: [{ provider: "claude-code" }],
      name: "superpowers",
    });
    await waitFor(() =>
      expect(store.getSnapshot().toasts[0]).toMatchObject({
        tone: "info",
        title: "Disabled superpowers",
      }),
    );
  });

  test("a refused toggle is reported as an error, not success", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.preview", (params: unknown) =>
      pluginPreview(params as PluginPreview["request"]),
    );
    bridge.on("plugin.disable", () =>
      pluginOutcome("plugin.disable", [
        {
          target: personal("claude-code"),
          status: "refused",
          error: {
            code: "LZ-EXTENSION-DRIFT",
            message: "native plugin state/version changed after preview",
          },
          observed: null,
          rollbackStatus: "not-needed",
        },
      ]),
    );
    const user = userEvent.setup();
    const { store } = mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("switch", { name: "Disable superpowers" }),
    );
    await waitFor(() =>
      expect(store.getSnapshot().toasts[0]).toMatchObject({
        tone: "error",
        title: "superpowers was not disabled",
        detail: "native plugin state/version changed after preview",
      }),
    );
  });

  test("uninstall shows the preview's exact commands before anything is applied", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.preview", (params: unknown) => {
      const request = params as PluginPreview["request"];
      return pluginPreview(request, {
        targets: [
          {
            target: request.targets[0]!,
            before: null,
            commands: [
              ["plugin", "uninstall", "superpowers", "--scope", "user"],
            ],
            error: null,
          },
        ],
      });
    });
    bridge.on("plugin.uninstall", () =>
      pluginOutcome("plugin.uninstall", [
        {
          target: personal("claude-code"),
          status: "applied",
          error: null,
          observed: null,
          rollbackStatus: "not-needed",
        },
      ]),
    );
    const user = userEvent.setup();
    mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("button", { name: "More for superpowers" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Uninstall" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Uninstall superpowers",
    });
    const commands = await within(dialog).findByLabelText(
      "Commands for Claude Code · Personal",
    );
    expect(commands).toHaveTextContent(
      "plugin uninstall superpowers --scope user",
    );
    expect(bridge.callsTo("plugin.preview")[0]).toEqual({
      action: "uninstall",
      targets: [{ provider: "claude-code" }],
      name: "superpowers",
    });
    expect(bridge.callsTo("plugin.uninstall")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Uninstall" }));
    await waitFor(() =>
      expect(bridge.callsTo("plugin.uninstall")[0]).toEqual({
        previewId: PREVIEW_ID,
        expectedRevision: 7,
      }),
    );
    expect(await within(dialog).findByText(/Applied on 1 target/)).toBeTruthy();
  });

  test("a target error in the preview keeps the destructive button off", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.preview", (params: unknown) =>
      pluginPreview(params as PluginPreview["request"], {
        targets: [
          {
            target: personal("claude-code"),
            before: null,
            commands: [],
            error: {
              code: "LZ-EXTENSION-NATIVE-FAILED",
              message: "native command failed (output withheld)",
            },
          },
        ],
      }),
    );
    const user = userEvent.setup();
    mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("button", { name: "More for superpowers" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Uninstall" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Uninstall superpowers",
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "LZ-EXTENSION-NATIVE-FAILED",
    );
    expect(
      within(dialog).getByRole("button", { name: "Uninstall" }),
    ).toBeDisabled();
  });

  test("a marketplace is removed through its own preview, and added from the inline form", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.preview", (params: unknown) =>
      pluginPreview(params as PluginPreview["request"]),
    );
    const user = userEvent.setup();
    mount(bridge, "plugins");
    const markets = await screen.findByRole("list", { name: "Marketplaces" });
    expect(markets).toHaveTextContent("acme-market");
    expect(markets).toHaveTextContent("acme/market");
    await user.click(
      within(markets).getByRole("button", { name: "More for acme-market" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    const removal = await screen.findByRole("dialog", {
      name: "Remove marketplace acme-market",
    });
    await within(removal).findByLabelText(
      "Commands for Claude Code · Personal",
    );
    expect(bridge.callsTo("plugin.preview")[0]).toEqual({
      action: "marketplace-remove",
      targets: [{ provider: "claude-code" }],
      name: "acme-market",
    });
    await user.click(within(removal).getByRole("button", { name: "Cancel" }));

    await user.type(screen.getByLabelText("Marketplace name"), "tools");
    await user.type(screen.getByLabelText("Marketplace source"), "acme/tools");
    await user.click(screen.getByRole("button", { name: "Add marketplace" }));
    await screen.findByRole("dialog", { name: "Add marketplace tools" });
    await waitFor(() =>
      expect(bridge.callsTo("plugin.preview")[1]).toEqual({
        action: "marketplace-add",
        targets: [{ provider: "claude-code" }],
        name: "tools",
        marketplace: { name: "tools", source: "acme/tools" },
      }),
    );
  });

  test("the install dialog plans per target, shows errors, and reports every outcome", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.preview", (params: unknown) => {
      const request = params as PluginPreview["request"];
      return pluginPreview(request, {
        targets: [
          {
            target: request.targets[0]!,
            before: null,
            commands: [
              ["plugin", "marketplace", "add", "acme/market"],
              ["plugin", "install", "notes@acme-market", "--scope", "user"],
            ],
            error: null,
          },
          {
            target: request.targets[1]!,
            before: null,
            commands: [],
            error: {
              code: "LZ-EXTENSION-UNSUPPORTED",
              message: "unsupported: native plugin action is unavailable",
            },
          },
        ],
      });
    });
    bridge.on("plugin.install", () =>
      pluginOutcome("plugin.install", [
        {
          target: personal("claude-code"),
          status: "applied",
          error: null,
          observed: null,
          rollbackStatus: "not-needed",
        },
        {
          target: personal("github-copilot"),
          status: "unsupported-or-unavailable",
          error: {
            code: "LZ-EXTENSION-UNSUPPORTED",
            message: "unsupported: native plugin action is unavailable",
          },
          observed: null,
          rollbackStatus: "not-needed",
          limitations: ["native package downloads may leave cache files"],
        },
      ]),
    );
    const user = userEvent.setup();
    mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("button", { name: "Install plugin" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Install plugin",
    });
    // Claude Code is chosen for the open tab; OpenCode waits for an npm name.
    expect(
      within(dialog).getByRole("checkbox", { name: /Claude Code · Personal/ }),
    ).toBeChecked();
    expect(
      within(dialog).queryByRole("checkbox", { name: /OpenCode/ }),
    ).toBeNull();
    await user.type(
      within(dialog).getByLabelText("Plugin"),
      "notes@acme-market",
    );
    expect(
      within(dialog).queryByRole("checkbox", { name: /OpenCode/ }),
    ).toBeNull();
    await user.type(
      within(dialog).getByLabelText("Marketplace source"),
      "acme/market",
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /GitHub Copilot · Personal/,
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Preview" }));
    await within(dialog).findByLabelText("Planned changes");
    expect(bridge.callsTo("plugin.preview")[0]).toEqual({
      action: "install",
      targets: [{ provider: "claude-code" }, { provider: "github-copilot" }],
      name: "notes@acme-market",
      marketplace: { name: "acme-market", source: "acme/market" },
    });
    expect(
      within(dialog).getByLabelText("Commands for Claude Code · Personal"),
    ).toHaveTextContent(
      "plugin marketplace add acme/market plugin install notes@acme-market --scope user",
    );
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "LZ-EXTENSION-UNSUPPORTED",
    );
    expect(bridge.callsTo("plugin.install")).toHaveLength(0);
    await user.click(
      within(dialog).getByRole("button", { name: "Install on 1 target" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("plugin.install")[0]).toEqual({
        previewId: PREVIEW_ID,
        expectedRevision: 7,
      }),
    );
    const results = await within(dialog).findByLabelText("Results");
    expect(
      within(dialog).getByText(/Not every target succeeded: 1 of 2 applied\./),
    ).toBeTruthy();
    expect(results).toHaveTextContent("applied");
    expect(results).toHaveTextContent("unsupported or unavailable");
    expect(results).toHaveTextContent("LZ-EXTENSION-UNSUPPORTED");
    expect(results).toHaveTextContent("may leave cache files");
  });

  test("OpenCode is offered once the name looks like an npm module", async () => {
    const bridge = pluginBridge();
    const user = userEvent.setup();
    mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("button", { name: "Install plugin" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Install plugin",
    });
    await user.type(within(dialog).getByLabelText("Plugin"), "oh-my-opencode");
    expect(
      within(dialog).getByRole("checkbox", { name: /OpenCode · Personal/ }),
    ).toBeInTheDocument();
  });

  test("a marketplace source needs a plugin@marketplace name", async () => {
    const bridge = pluginBridge();
    const user = userEvent.setup();
    mount(bridge, "plugins");
    await user.click(
      await screen.findByRole("button", { name: "Install plugin" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Install plugin",
    });
    await user.type(within(dialog).getByLabelText("Plugin"), "notes");
    await user.type(
      within(dialog).getByLabelText("Marketplace source"),
      "acme/market",
    );
    expect(
      within(dialog).getByRole("button", { name: "Preview" }),
    ).toBeDisabled();
    expect(dialog).toHaveTextContent("Name the plugin as plugin@marketplace");
  });

  test("the plugin list is shown as the harnesses report it, with the pending note", async () => {
    const bridge = pluginBridge();
    bridge.on("plugin.list", () =>
      pluginList({
        pending: {
          kind: "plugin",
          backupDirectory: "C:\\Lazoo\\extensions\\operations\\zzz",
        },
      }),
    );
    mount(bridge, "plugins");
    const note = await screen.findByText("Changes are paused.");
    expect(note.closest(".ext-note")).toHaveTextContent(
      "C:\\Lazoo\\extensions\\operations\\zzz",
    );
    expect(
      screen.getByRole("switch", { name: "Disable superpowers" }),
    ).toBeDisabled();
  });
});
