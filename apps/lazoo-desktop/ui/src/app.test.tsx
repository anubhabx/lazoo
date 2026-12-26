import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { App } from "./App";
import type { AuthorityMode } from "./lib/protocol";
import { Store } from "./lib/store";
import { createFakeBridge, type FakeBridge } from "./test/fakeBridge";
import {
  CONVERSATION_ID,
  TASK_ID,
  conversation,
  conversations,
  event,
  inboxItem,
  launcher,
  project,
  status,
  terminalStatus,
  turnRecord,
  workerCard,
} from "./test/fixtures";

vi.mock("@xterm/xterm", () => {
  class Terminal {
    element: HTMLElement | null = null;
    unicode = { activeVersion: "6" };
    options = {};
    loadAddon() {}
    onData() {
      return { dispose() {} };
    }
    onBinary() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    open(container: HTMLElement) {
      this.element = document.createElement("div");
      this.element.className = "xterm";
      container.appendChild(this.element);
    }
    write() {}
    reset() {}
    resize() {}
    clearTextureAtlas() {}
    dispose() {}
  }
  return { Terminal };
});
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    activate() {}
    dispose() {}
    fit() {}
    proposeDimensions() {
      return { cols: 100, rows: 30 };
    }
  },
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    activate() {}
    dispose() {}
    onContextLoss() {}
  },
}));
vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {
    activate() {}
    dispose() {}
  },
}));

function scripted(): FakeBridge {
  const bridge = createFakeBridge();
  bridge.on("system.status", status());
  bridge.on("project.list", [project()]);
  bridge.on("workspace.conversations", conversations());
  bridge.on("workspace.launcher", launcher());
  bridge.on("inbox.counts", {
    version: 1,
    counts: {
      unresolved: 0,
      approvals: 0,
      permissions: 0,
      incidents: 0,
      watching: 0,
    },
    eventHighWater: 40,
  });
  bridge.on("native.trust.list", []);
  bridge.on("workspace.conversation", conversation());
  bridge.on("turn.show", turnRecord());
  bridge.on(
    "session.terminal.status",
    terminalStatus({
      viewable: false,
      viewBlockingReason:
        "the provider does not support a native read-only view",
    }),
  );
  bridge.on("inbox.list", {
    version: 1,
    items: [],
    counts: {
      unresolved: 0,
      approvals: 0,
      permissions: 0,
      incidents: 0,
      watching: 0,
    },
    eventHighWater: 40,
    truncated: false,
    nextBefore: null,
  });
  bridge.on("session.list", []);
  bridge.on("provider.accounts.list", {
    version: 1,
    accounts: [],
    policies: [],
  });
  bridge.on("provider.accounts.put", { ok: true });
  bridge.on("provider.accounts.remove", { ok: true });
  bridge.on("provider.accounts.policy", { ok: true });
  bridge.on("session.resources", () => {
    throw { code: "LZ-SESSION-NOT-LIVE", message: "not live" };
  });
  return bridge;
}

async function expectNoSeriousViolations(container: HTMLElement) {
  const results = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
  });
  const serious = results.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious",
  );
  expect(serious).toEqual([]);
}

function mount(bridge: FakeBridge) {
  const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
  const view = render(<App store={store} bridge={bridge} />);
  return { store, ...view };
}

beforeEach(() => {
  localStorage.clear();
});

describe("shell", () => {
  test("renders the titlebar controls, the rail, and the launcher with the remembered lead", async () => {
    const bridge = scripted();
    const { container } = mount(bridge);
    expect(
      await screen.findByLabelText("Open command palette"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Minimize window")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Maximize or restore window"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Close window")).toBeInTheDocument();
    expect(screen.getByText("New work")).toBeInTheDocument();
    expect(
      await screen.findByText("fix flaky daemon test"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "What should the team work on?" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: /mira/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(
      screen.getByText(/led your last conversation here/),
    ).toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  test("full access is named and explained where a request's authority is picked", async () => {
    const help =
      /runs commands and changes any file on this computer without asking, with no sandbox/i;
    const bridge = scripted();
    const lead = {
      ...launcher().leads[0]!,
      authorityModes: ["ask", "full-access"] as AuthorityMode[],
    };
    bridge.on("workspace.launcher", launcher({ leads: [lead] }));
    const user = userEvent.setup();
    mount(bridge);
    const start = await screen.findByLabelText("Authority");
    expect(start).toHaveValue("ask");
    expect(screen.queryByText(help)).not.toBeInTheDocument();
    await user.selectOptions(start, "Full access");
    expect(screen.getByText(help)).toBeInTheDocument();

    await user.click(await screen.findByText("fix flaky daemon test"));
    const request = await screen.findByLabelText("Authority for this request");
    expect(screen.queryByText(help)).not.toBeInTheDocument();
    await user.selectOptions(request, "Full access");
    expect(screen.getByText(help)).toBeInTheDocument();
  });

  test("only keeps the current page and distinguishes pointer from shortcut navigation", async () => {
    const user = userEvent.setup();
    const { container } = mount(scripted());
    const shell = container.querySelector(".shell")!;
    const workspace = await screen.findByRole("main", { name: "Workspace" });
    await user.click(await screen.findByRole("button", { name: "Settings" }));
    expect(shell).toHaveAttribute("data-input", "pointer");
    expect(
      within(workspace).getByRole("heading", { name: "General" }),
    ).toBeInTheDocument();
    expect(workspace.childElementCount).toBe(1);
    await user.keyboard("{Control>}n{/Control}");
    expect(shell).toHaveAttribute("data-input", "keyboard");
    expect(
      within(workspace).queryByRole("heading", { name: "General" }),
    ).not.toBeInTheDocument();
    expect(workspace.childElementCount).toBe(1);
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(shell).toHaveAttribute("data-input", "pointer");
  });

  test("a blocked lead cannot start and the first blocking reason is shown", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.launcher",
      launcher({
        leads: [
          launcher().leads[0]!,
          {
            ...launcher().leads[0]!,
            employeeId: "other",
            name: "ash",
            startable: false,
            blockingReason: "OpenCode has no verified model",
            provider: "opencode",
          },
        ],
      }),
    );
    const user = userEvent.setup();
    mount(bridge);
    await screen.findByRole("radio", { name: /mira/ });
    await user.click(screen.getByRole("radio", { name: /ash/ }));
    await user.type(
      screen.getByLabelText("What should the team work on?"),
      "do a thing",
    );
    await user.click(screen.getByRole("button", { name: "Start" }));
    expect(bridge.callsTo("conversation.create")).toHaveLength(0);
    expect(
      screen.getAllByText("OpenCode has no verified model").length,
    ).toBeGreaterThan(0);
  });

  test("an unverified lead can be checked from the launcher", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.launcher",
      launcher({
        leads: [
          {
            ...launcher().leads[0]!,
            provider: "opencode",
            model: "opencode/some-model",
            availability: "unverified",
            startable: false,
            blockingReason: "provider model readiness has not been verified",
          },
        ],
      }),
    );
    bridge.on("provider.accounts.verify", {
      modelAnswered: true,
      routeVerified: true,
    });
    mount(bridge);
    await userEvent.click(
      await screen.findByRole("button", { name: "Check it now" }),
    );
    expect(bridge.callsTo("provider.accounts.verify")[0]).toMatchObject({
      provider: "opencode",
      model: "opencode/some-model",
    });
  });

  test("the command palette opens with Ctrl+K, filters, and navigates", async () => {
    const bridge = scripted();
    const user = userEvent.setup();
    mount(bridge);
    await screen.findByLabelText("Open command palette");
    await user.keyboard("{Control>}k{/Control}");
    const search = await screen.findByLabelText("Search commands");
    await user.type(search, "inbox");
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "Inbox" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByLabelText("Search commands"),
      ).not.toBeInTheDocument(),
    );
  });
});

describe("settings", () => {
  test("a new employee is created from a dialog, not an always-open form", async () => {
    const bridge = scripted();
    bridge.on("employee.list", []);
    bridge.on("employee.create", { employee: { id: "e1" } });
    const user = userEvent.setup();
    const { store } = mount(bridge);
    store.navigate({ kind: "settings", section: "employees" });
    await screen.findByRole("heading", { name: "Employees" });
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New employee" }));
    await user.type(await screen.findByLabelText("Name"), "nova");
    await user.click(screen.getByRole("button", { name: "Create employee" }));
    await waitFor(() =>
      expect(bridge.callsTo("employee.create")[0]).toMatchObject({
        name: "nova",
        provider: "codex",
        authorityMode: "ask",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText("Name")).not.toBeInTheDocument(),
    );
  });
});

describe("conversation", () => {
  test("opens with the lead as the main tab, shows the transcript, and adds a worker tab when one starts", async () => {
    const bridge = scripted();
    const user = userEvent.setup();
    const { store, container } = mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    const tabs = await screen.findByRole("tablist", { name: "Agents" });
    expect(
      within(tabs).getByRole("tab", { name: /mira, lead, busy/ }),
    ).toBeInTheDocument();
    // Native first: Lazoo's record of the turn is in Activity, not a second pane.
    expect(
      screen.queryByRole("button", { name: "Transcript" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open details" }));
    expect(
      await screen.findByText(
        "Fix the flaky daemon test without widening timeouts.",
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Reproduced locally in 4 of 20 runs."),
    ).toBeInTheDocument();

    bridge.on(
      "workspace.conversation",
      conversation({ workers: [workerCard()], eventHighWater: 41 }),
    );
    act(() => bridge.emit(event(41, "task.started")));
    expect(
      await within(tabs).findByRole("tab", {
        name: /rune, Reproduce across 20 runs, running/,
      }),
    ).toBeInTheDocument();
    expect(store.getSnapshot().conversation?.workers).toHaveLength(1);
    await expectNoSeriousViolations(container);
  });

  test("the native pane states the daemon's reason when no view is possible", async () => {
    const bridge = scripted();
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    expect(
      await screen.findByText("Native view unavailable"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("the provider does not support a native read-only view"),
    ).toBeInTheDocument();
    expect(bridge.callsTo("session.terminal.view")).toHaveLength(0);
  });

  test("a viewable session opens the native view once with measured dimensions", async () => {
    const bridge = scripted();
    bridge.on("session.list", [
      { id: terminalStatus().sessionId, employeeId: "lead", state: "idle" },
    ]);
    bridge.on("session.terminal.status", terminalStatus());
    bridge.on("session.terminal.view", () => ({
      sessionId: terminalStatus().sessionId,
      terminal: {
        id: "term-1",
        bootId: terminalStatus().bootId,
        pid: 1,
        executable: "codex",
        args: [],
        cwd: "",
        columns: 100,
        rows: 30,
        revision: 1,
        live: true,
        exitCode: null,
      },
    }));
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    await waitFor(() =>
      expect(bridge.callsTo("session.terminal.view")).toHaveLength(1),
    );
    const params = bridge.callsTo("session.terminal.view")[0] as Record<
      string,
      unknown
    >;
    expect(params).toMatchObject({
      id: terminalStatus().sessionId,
      expectedRevision: 3,
      columns: 100,
      rows: 30,
    });
    expect(typeof params.idempotencyKey).toBe("string");
    expect(await screen.findByText(/· read-only/)).toBeInTheDocument();
    await waitFor(() => expect(bridge.terminalFrames).toHaveLength(1));
  });

  test("the attention strip offers the item's actions and sends the first one as data", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.conversation",
      conversation({ attention: [inboxItem()], workers: [workerCard()] }),
    );
    bridge.on("approval.decide", { ok: true });
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    const strip = await screen.findByLabelText("Needs you");
    await user.click(
      within(strip).getByRole("button", { name: "Approve once" }),
    );
    const sent = bridge.callsTo("approval.decide")[0] as Record<
      string,
      unknown
    >;
    expect(sent.decision).toBe("approve");
    expect(sent.expectedRevision).toBe(3);
  });

  test("the composer sends a turn to the lead on Enter and keeps newlines on Shift+Enter", async () => {
    const bridge = scripted();
    bridge.on("turn.submit", { turn: { id: "t2" } });
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    const box = await screen.findByLabelText("Message to the lead");
    await user.type(box, "first line{Shift>}{Enter}{/Shift}second line");
    expect(bridge.callsTo("turn.submit")).toHaveLength(0);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(bridge.callsTo("turn.submit")).toHaveLength(1));
    const sent = bridge.callsTo("turn.submit")[0] as Record<string, unknown>;
    expect(sent.text).toBe("first line\nsecond line");
    expect(sent.conversationId).toBe(CONVERSATION_ID);
    expect(sent.activateIfNeeded).toBe(true);
  });

  test("a message to a busy lead is confirmed as queued", async () => {
    const bridge = scripted();
    bridge.on("turn.submit", {
      turn: { id: "t3", state: "recorded" },
      message: { delivery: { state: "queued" } },
    });
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    const box = await screen.findByLabelText("Message to the lead");
    expect(box).toHaveAttribute(
      "placeholder",
      expect.stringContaining("your message queues"),
    );
    await user.type(box, "also check the WAL{Enter}");
    expect(await screen.findByText("Queued for mira")).toBeInTheDocument();
  });

  test("destructive worker actions ask for confirmation before sending", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.conversation",
      conversation({ workers: [workerCard()] }),
    );
    bridge.on("task.cancel", { ok: true });
    const user = userEvent.setup();
    const { store } = mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    await screen.findByRole("tablist", { name: "Agents" });
    act(() => store.focusTab(TASK_ID));
    // Destructive actions never take the inline slot; they sit in the agent's menu.
    expect(
      screen.queryByRole("button", { name: "Cancel" }),
    ).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /^More for / }));
    await user.click(screen.getByRole("menuitem", { name: "Cancel" }));
    expect(bridge.callsTo("task.cancel")).toHaveLength(0);
    const confirm = await screen.findByRole("dialog");
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(bridge.callsTo("task.cancel")).toHaveLength(1));
  });
});

describe("finished workers", () => {
  test("a finished worker without a card session is looked up among suspended sessions for attach", async () => {
    const bridge = scripted();
    const suspendedId = "ababab00-0000-4000-8000-00000000ab01";
    bridge.on("session.list", [
      {
        id: suspendedId,
        employeeId: workerCard().employeeId,
        employeeConfigurationRevision: 1,
        provider: "codex",
        state: "suspended",
        revision: 4,
        ownerBootId: null,
        nativeSessionId: "thread-9",
        nativeHostPid: null,
        failureCode: null,
        failureMessage: null,
        createdAt: "2026-10-31T10:00:00Z",
        updatedAt: "2026-10-31T10:05:00Z",
        startedAt: "2026-10-31T10:00:00Z",
        stoppedAt: "2026-10-31T10:05:00Z",
      },
    ]);
    bridge.on(
      "workspace.conversation",
      conversation({
        workers: [
          workerCard({
            state: "complete",
            taskState: "completed",
            session: null,
            actions: [],
          }),
        ],
      }),
    );
    bridge.on("session.terminal.status", (params: unknown) =>
      terminalStatus({
        sessionId: String((params as { id: string }).id),
        viewable: false,
        viewBlockingCode: "LZ-SESSION-STATE",
        viewBlockingReason: "only daemon-owned idle sessions can be viewed",
        attachable: true,
        blockingCode: null,
        blockingReason: null,
      }),
    );
    const user = userEvent.setup();
    const { store } = mount(bridge);
    await user.click(await screen.findByText("fix flaky daemon test"));
    await screen.findByRole("tablist", { name: "Agents" });
    act(() => store.focusTab(TASK_ID));
    await waitFor(() =>
      expect(
        bridge
          .callsTo("session.terminal.status")
          .some((p) => (p as { id: string }).id === suspendedId),
      ).toBe(true),
    );
    expect(
      await screen.findByRole("button", { name: "Attach and take over" }),
    ).toBeInTheDocument();
  });
});

describe("inbox", () => {
  test("lists items with their actions and deep-links into the conversation", async () => {
    const bridge = scripted();
    bridge.on("inbox.list", {
      version: 1,
      items: [inboxItem()],
      counts: {
        unresolved: 1,
        approvals: 1,
        permissions: 0,
        incidents: 0,
        watching: 0,
      },
      eventHighWater: 40,
      truncated: false,
      nextBefore: null,
    });
    const user = userEvent.setup();
    const { store, container } = mount(bridge);
    await user.click(await screen.findByRole("button", { name: /^Inbox/ }));
    expect(
      await screen.findByRole("button", { name: "Approve once" }),
    ).toBeInTheDocument();
    await expectNoSeriousViolations(container);
    await user.click(screen.getByRole("button", { name: /Open wants to run/ }));
    expect(store.getSnapshot().route).toEqual({
      kind: "conversation",
      id: CONVERSATION_ID,
      tab: TASK_ID,
    });
  });
});

describe("offline", () => {
  test("a missing bridge is stated plainly and nothing is simulated", async () => {
    const bridge = createFakeBridge();
    for (const method of [
      "system.status",
      "project.list",
      "workspace.conversations",
      "workspace.launcher",
      "inbox.counts",
      "native.trust.list",
    ]) {
      bridge.fail(method, {
        code: "LZ-DESKTOP-BRIDGE-MISSING",
        message: "The secure Tauri bridge is unavailable in this window.",
      });
    }
    bridge.subscribeEvents = async () => {
      throw {
        code: "LZ-DESKTOP-BRIDGE-MISSING",
        message: "The secure Tauri bridge is unavailable in this window.",
      };
    };
    mount(bridge);
    expect(await screen.findByText("Daemon offline")).toBeInTheDocument();
    expect(
      screen.getAllByText(/secure Tauri bridge is unavailable/).length,
    ).toBeGreaterThan(0);
  });
});

describe("projects in the sidebar", () => {
  test("a project opens its home, expands its conversations, and reads them by project", async () => {
    const bridge = scripted();
    bridge.on("workspace.conversations", (params: unknown) => {
      const projectId = (params as { projectId: string | null }).projectId;
      return projectId
        ? {
            ...conversations([
              {
                ...conversations().conversations[0]!,
                id: "33333333-3333-4333-8333-333333333399",
                title: "tidy the project readme",
              },
            ]),
            projectId,
          }
        : conversations();
    });
    bridge.on("workspace.launcher", (params: unknown) =>
      launcher({
        project: (params as { projectId: string | null }).projectId
          ? project()
          : null,
      }),
    );
    const user = userEvent.setup();
    const { store, container } = mount(bridge);
    const projects = await screen.findByRole("region", { name: "Projects" });
    await user.click(
      await within(projects).findByRole("button", {
        name: "Desktop acceptance",
      }),
    );
    expect(store.getSnapshot().spaceId).toBe(project().id);
    expect(
      await within(projects).findByText("tidy the project readme"),
    ).toBeInTheDocument();
    expect(
      within(projects).getByRole("button", {
        name: "Collapse Desktop acceptance",
      }),
    ).toHaveAttribute("aria-expanded", "true");
    const reads = bridge.callsTo("workspace.conversations") as {
      projectId: string | null;
    }[];
    expect(reads.some((read) => read.projectId === project().id)).toBe(true);
    await expectNoSeriousViolations(container);
  });

  test("Ctrl+B collapses and restores the sidebar", async () => {
    const bridge = scripted();
    const user = userEvent.setup();
    const { container } = mount(bridge);
    await screen.findByText("New work");
    const shell = container.querySelector(".shell")!;
    expect(shell).toHaveAttribute("data-sidebar", "open");
    await user.keyboard("{Control>}b{/Control}");
    expect(shell).toHaveAttribute("data-sidebar", "collapsed");
    await user.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(shell).toHaveAttribute("data-sidebar", "open");
  });
});

describe("archived chats", () => {
  test("only calls a project's next chat its first when there is no history", async () => {
    const bridge = scripted();
    bridge.on("workspace.conversations", (params: unknown) => ({
      ...conversations([]),
      projectId: (params as { projectId: string | null }).projectId,
    }));
    const user = userEvent.setup();
    mount(bridge);
    const projects = await screen.findByRole("region", { name: "Projects" });
    await user.click(
      await within(projects).findByRole("button", {
        name: "Expand Desktop acceptance",
      }),
    );
    expect(
      await within(projects).findByText("Start the first conversation"),
    ).toBeInTheDocument();
  });

  test("removes an archived project chat from both recent lists", async () => {
    const bridge = scripted();
    bridge.on("workspace.conversations", (params: unknown) => {
      const { projectId } = params as { projectId: string | null };
      return projectId
        ? {
            ...conversations([
              { ...conversations().conversations[0]!, marker: "completed" },
            ]),
            projectId,
          }
        : conversations([]);
    });
    bridge.on("workspace.launcher", (params: unknown) =>
      launcher({
        project: (params as { projectId: string | null }).projectId
          ? project()
          : null,
      }),
    );
    const user = userEvent.setup();
    mount(bridge);
    const projects = await screen.findByRole("region", { name: "Projects" });
    await user.click(
      await within(projects).findByRole("button", {
        name: "Desktop acceptance",
      }),
    );
    const recent = await screen.findByRole("region", {
      name: "Recent conversations",
    });
    expect(
      await within(recent).findByText("fix flaky daemon test"),
    ).toBeInTheDocument();
    await user.click(
      await within(projects).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(
      within(projects).getByText("Start a conversation"),
    ).toBeInTheDocument();
    expect(
      within(projects).queryByText("fix flaky daemon test"),
    ).not.toBeInTheDocument();
    expect(
      within(
        screen.getByRole("region", { name: "Recent conversations" }),
      ).queryByText("fix flaky daemon test"),
    ).not.toBeInTheDocument();
  });

  test("expands the project preview to manage a chat beyond the first five", async () => {
    const bridge = scripted();
    const rows = Array.from({ length: 7 }, (_, i) => ({
      ...conversations().conversations[0]!,
      id: `33333333-3333-4333-8333-33333333339${i}`,
      title: `Project chat ${i + 1}`,
      marker: "completed" as const,
    }));
    bridge.on("workspace.conversations", (params: unknown) => {
      const { projectId } = params as { projectId: string | null };
      return projectId
        ? { ...conversations(rows), projectId }
        : conversations([]);
    });
    const user = userEvent.setup();
    mount(bridge);
    const projects = await screen.findByRole("region", { name: "Projects" });
    await user.click(
      await within(projects).findByRole("button", {
        name: "Expand Desktop acceptance",
      }),
    );
    await user.click(
      await within(projects).findByRole("button", { name: "Show all 7" }),
    );
    await user.click(
      within(projects).getByRole("button", {
        name: "Chat actions for Project chat 7",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(
      within(projects).queryByText("Project chat 7"),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Archived chats" })).getByText(
        "Project chat 7",
      ),
    ).toBeInTheDocument();
  });

  test("states when no chats are archived on this device", async () => {
    const bridge = scripted();
    mount(bridge);
    const archived = await screen.findByRole("region", {
      name: "Archived chats",
    });
    expect(
      within(archived).getByText("No archived chats on this device"),
    ).toBeInTheDocument();
  });

  test("archives a chat locally and restores it after a restart", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.conversations",
      conversations([
        { ...conversations().conversations[0]!, marker: "completed" },
      ]),
    );
    const user = userEvent.setup();
    const first = mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    await user.click(
      await within(recents).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(
      within(recents).queryByText("fix flaky daemon test"),
    ).not.toBeInTheDocument();
    expect(localStorage.getItem("lazoo.archived-chats.v1")).toBe(
      JSON.stringify({ [CONVERSATION_ID]: "fix flaky daemon test" }),
    );
    first.unmount();

    const { store } = mount(bridge);
    const archived = await screen.findByRole("region", {
      name: "Archived chats",
    });
    const archivedChat = within(archived).getByRole("button", {
      name: "fix flaky daemon test, Archived on this device",
    });
    await user.click(archivedChat);
    expect(store.getSnapshot().route).toMatchObject({
      kind: "conversation",
      id: CONVERSATION_ID,
    });
    expect(archivedChat).toHaveAttribute("aria-current", "page");
    await user.click(
      within(archived).getByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Restore" }));
    expect(
      within(archived).queryByText("fix flaky daemon test"),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Recents" })).getByText(
        "fix flaky daemon test",
      ),
    ).toBeInTheDocument();
  });

  test("filters archived chats by their title", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.conversations",
      conversations([
        {
          ...conversations().conversations[0]!,
          title: "first chat",
          marker: "completed",
        },
        {
          ...conversations().conversations[0]!,
          id: "33333333-3333-4333-8333-333333333399",
          title: "second chat",
          marker: "completed",
        },
      ]),
    );
    const user = userEvent.setup();
    mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    for (const title of ["first chat", "second chat"]) {
      await user.click(
        await within(recents).findByRole("button", {
          name: `Chat actions for ${title}`,
        }),
      );
      await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    }
    const archived = screen.getByRole("region", { name: "Archived chats" });
    await user.type(
      within(archived).getByRole("searchbox", {
        name: "Search archived chats",
      }),
      "second",
    );
    expect(within(archived).getByText("second chat")).toBeInTheDocument();
    expect(within(archived).queryByText("first chat")).not.toBeInTheDocument();
  });

  test("warns when the archive preference cannot be saved", async () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage is full");
      });
    const bridge = scripted();
    bridge.on(
      "workspace.conversations",
      conversations([
        { ...conversations().conversations[0]!, marker: "completed" },
      ]),
    );
    const user = userEvent.setup();
    mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    await user.click(
      await within(recents).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(
      await screen.findByText("Archive preference was not saved"),
    ).toBeInTheDocument();
    setItem.mockRestore();
  });

  test("keeps a working chat in Recents instead of archiving it", async () => {
    const bridge = scripted();
    const user = userEvent.setup();
    mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    await user.click(
      await within(recents).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    expect(
      screen.getByRole("menuitem", {
        name: "Archive unavailable while working",
      }),
    ).toBeDisabled();
    expect(
      within(recents).getByText("fix flaky daemon test"),
    ).toBeInTheDocument();
  });

  test("keeps archived conversations that need a decision visible", async () => {
    localStorage.setItem(
      "lazoo.archived-chats.v1",
      JSON.stringify({ [CONVERSATION_ID]: "fix flaky daemon test" }),
    );
    const bridge = scripted();
    bridge.on(
      "workspace.conversations",
      conversations([
        { ...conversations().conversations[0]!, marker: "needs-attention" },
      ]),
    );
    const user = userEvent.setup();
    mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    await user.click(
      await within(recents).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    expect(
      screen.getByRole("menuitem", {
        name: "Archive unavailable while waiting for you",
      }),
    ).toBeDisabled();
  });

  test("uses a live title for archived-chat search after a rename", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.conversations",
      conversations([
        { ...conversations().conversations[0]!, marker: "completed" },
      ]),
    );
    const user = userEvent.setup();
    const { store } = mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    await user.click(
      await within(recents).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    bridge.on(
      "workspace.conversations",
      conversations([
        {
          ...conversations().conversations[0]!,
          marker: "completed",
          title: "renamed chat",
        },
      ]),
    );
    await store.refresh("conversations");
    const archived = screen.getByRole("region", { name: "Archived chats" });
    await user.type(
      within(archived).getByRole("searchbox", {
        name: "Search archived chats",
      }),
      "renamed",
    );
    expect(within(archived).getByText("renamed chat")).toBeInTheDocument();
    expect(
      within(archived).queryByText("fix flaky daemon test"),
    ).not.toBeInTheDocument();
  });

  test("labels archived chats in command search", async () => {
    const bridge = scripted();
    bridge.on(
      "workspace.conversations",
      conversations([
        { ...conversations().conversations[0]!, marker: "completed" },
      ]),
    );
    const user = userEvent.setup();
    mount(bridge);
    const recents = await screen.findByRole("region", { name: "Recents" });
    await user.click(
      await within(recents).findByRole("button", {
        name: "Chat actions for fix flaky daemon test",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    await user.keyboard("{Control>}k{/Control}");
    const search = await screen.findByLabelText("Search commands");
    await user.type(search, "flaky");
    expect(
      screen.getByRole("option", {
        name: /fix flaky daemon test.*archived/i,
      }),
    ).toBeInTheDocument();
  });

  test("restores an archived chat whose row is outside the loaded page", async () => {
    const archivedId = "33333333-3333-4333-8333-333333333399";
    localStorage.setItem(
      "lazoo.archived-chats.v1",
      JSON.stringify({ [archivedId]: "Older project design" }),
    );
    const bridge = scripted();
    const user = userEvent.setup();
    mount(bridge);
    const archived = await screen.findByRole("region", {
      name: "Archived chats",
    });
    await user.type(within(archived).getByRole("searchbox"), "older project");
    await user.click(
      within(archived).getByRole("button", {
        name: "Chat actions for Older project design",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Restore" }));
    expect(localStorage.getItem("lazoo.archived-chats.v1")).toBe("{}");
  });
});

describe("first-run setup", () => {
  function withHarnesses(bridge: FakeBridge) {
    bridge.on("provider.list", [
      {
        provider: "claude-code",
        detected: true,
        executable: "claude.exe",
        discoverySource: "path",
      },
      {
        provider: "codex",
        detected: true,
        executable: "codex.cmd",
        discoverySource: "path",
      },
      {
        provider: "opencode",
        detected: false,
        executable: null,
        discoverySource: null,
      },
    ]);
    bridge.on("employee.list", []);
    bridge.on("employee.create", (params: unknown) => ({
      employee: { id: `id-${(params as { name: string }).name}` },
      rosterRevision: 2,
      eventSequence: 41,
    }));
    return bridge;
  }

  test("offers the recommended team once and creates every agent as data", async () => {
    const bridge = withHarnesses(scripted());
    const user = userEvent.setup();
    const { store, container, unmount } = mount(bridge);
    const dialog = await screen.findByRole("dialog", {
      name: "Set up your team",
    });
    expect(within(dialog).getByText("atlas")).toBeInTheDocument();
    expect(within(dialog).getByText("opus · high")).toBeInTheDocument();
    await expectNoSeriousViolations(container);
    await user.click(
      within(dialog).getByRole("button", { name: "Create 4 agents" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Your team is ready" }),
    ).toBeInTheDocument();
    const created = bridge.callsTo("employee.create") as Record<
      string,
      unknown
    >[];
    expect(created.map((params) => params.name)).toEqual([
      "atlas",
      "forge",
      "pixel",
      "sentinel",
    ]);
    expect(created[0]).toMatchObject({
      provider: "claude-code",
      role: "lead",
      model: "opus",
      reasoningEffort: "high",
      authorityMode: "self-decision",
      activationPolicy: "notice-turns",
      enabled: true,
    });
    expect(typeof created[0]!.idempotencyKey).toBe("string");
    expect(created[3]).toMatchObject({
      provider: "codex",
      model: "gpt-6-astra",
      checkoutPolicy: "read-only",
    });
    expect(store.getSnapshot().preferredLeadId).toBe("id-atlas");
    unmount();

    // Offered once: the next launch does not open it by itself.
    mount(withHarnesses(scripted()));
    await screen.findByText("New work");
    await waitFor(() =>
      expect(bridge.callsTo("provider.list").length).toBeGreaterThan(0),
    );
    expect(
      screen.queryByRole("dialog", { name: "Set up your team" }),
    ).not.toBeInTheDocument();
  });

  test("a row can be edited and left out before creating", async () => {
    const bridge = withHarnesses(scripted());
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await screen.findByRole("dialog", {
      name: "Set up your team",
    });
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Include pixel" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Edit atlas" }),
    );
    await user.selectOptions(
      within(dialog).getByLabelText("Authority ceiling"),
      "Full access",
    );
    expect(
      within(dialog).getByText(/without asking, with no sandbox/),
    ).toBeInTheDocument();
    const name = await within(dialog).findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "orion");
    await user.click(
      within(dialog).getByRole("button", { name: "Create 3 agents" }),
    );
    await screen.findByRole("dialog", { name: "Your team is ready" });
    const created = bridge.callsTo("employee.create") as { name: string }[];
    expect(created.map((params) => params.name)).toEqual([
      "orion",
      "forge",
      "sentinel",
    ]);
  });
});
