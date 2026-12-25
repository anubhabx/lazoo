import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  BridgeProvider,
  StoreProvider,
  TerminalsProvider,
} from "../lib/context";
import type {
  ProviderAccountPolicy,
  ProviderAccountRecord,
} from "../lib/protocol";
import { Store } from "../lib/store";
import type { TerminalManager } from "../lib/terminals";
import { described, model } from "../test/describeFixtures";
import {
  describeProvider,
  forgetDescription,
} from "../lib/useProviderDescription";
import { createFakeBridge, type FakeBridge } from "../test/fakeBridge";
import { status, terminalRecord } from "../test/fixtures";
import { Toasts } from "../components/Toasts";
import { SettingsPage } from "./Settings";

function terminalsStub() {
  return {
    subscribe: () => () => undefined,
    getVersion: () => 0,
    mount: vi.fn(),
    adoptRecord: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
  };
}

function mount(bridge: FakeBridge) {
  const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
  const terminals = terminalsStub();
  store.navigate({ kind: "settings", section: "accounts" });
  const view = render(
    <StoreProvider value={store}>
      <BridgeProvider value={bridge}>
        <TerminalsProvider value={terminals as unknown as TerminalManager}>
          <SettingsPage />
          <Toasts />
        </TerminalsProvider>
      </BridgeProvider>
    </StoreProvider>,
  );
  return { store, terminals, ...view };
}

function account(
  id: string,
  label: string,
  extra: Partial<ProviderAccountRecord> = {},
  spec: Partial<ProviderAccountRecord["spec"]> = {},
): ProviderAccountRecord {
  return {
    spec: {
      id,
      provider: "codex",
      label,
      credentialKind: "native-profile",
      profileDirectory: "",
      credentialEnvironment: null,
      baseUrl: null,
      apiProtocol: null,
      backendProvider: null,
      models: [],
      enabled: true,
      ...spec,
    },
    revision: 2,
    hasSecret: false,
    deleted: false,
    selections: 0,
    requests: 0,
    failures: 0,
    cooldownUntil: 0,
    lastStatus: null,
    lastLatencyMillis: null,
    updatedAt: "2026-11-01T00:00:00Z",
    createdAt: "2026-11-01T00:00:00Z",
    reservePercent: null,
    exhaustedUntil: null,
    reserveEnforceable: true,
    reserveReason: null,
    windows: [],
    ...extra,
  };
}

const policy = (
  mode: ProviderAccountPolicy["mode"],
  extra: Partial<ProviderAccountPolicy> = {},
): ProviderAccountPolicy => ({
  provider: "codex",
  mode,
  accountId: null,
  revision: 7,
  order: [],
  ...extra,
});

/** A daemon with accounts and one policy that the UI's own calls change. */
function accountsBridge(
  accounts: ProviderAccountRecord[],
  current: ProviderAccountPolicy = policy("inherited"),
) {
  const bridge = createFakeBridge();
  const state = { accounts: [...accounts], policy: current };
  bridge.on("system.status", status());
  bridge.on("provider.accounts.list", () => ({
    version: 1,
    accounts: state.accounts,
    policies: [state.policy],
  }));
  bridge.on("provider.accounts.usage", {
    buckets: [],
    windows: [],
    observableProviders: {},
  });
  bridge.on("provider.accounts.policy", (params: unknown) => {
    state.policy = {
      ...(params as ProviderAccountPolicy),
      revision: state.policy.revision + 1,
    };
    return state.policy;
  });
  bridge.on("provider.accounts.put", (params: unknown) => {
    const { spec, expectedRevision, secret } = params as {
      spec: ProviderAccountRecord["spec"];
      expectedRevision: number;
      secret?: string;
    };
    const record = account(
      spec.id,
      spec.label,
      { revision: expectedRevision + 1, hasSecret: Boolean(secret) },
      spec,
    );
    state.accounts = [
      ...state.accounts.filter((entry) => entry.spec.id !== spec.id),
      record,
    ];
    return record;
  });
  bridge.on("provider.accounts.remove", (params: unknown) => {
    const { id } = params as { id: string };
    state.accounts = state.accounts.filter((entry) => entry.spec.id !== id);
    return { ok: true };
  });
  bridge.on("provider.accounts.login", terminalRecord());
  bridge.on("provider.describe", () => described());
  return { bridge, state };
}

/** Only setTimeout is faked, so the animation clock keeps real time. */
function useFakePolling() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout"],
    shouldAdvanceTime: true,
  });
}

const WORK = account("acc-1", "Work");
const PERSONAL = account("acc-2", "Personal");

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

describe("Accounts page", () => {
  test("the login on this computer comes first, then each account with who, plan and status", async () => {
    const { bridge } = accountsBridge([WORK]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId === "acc-1"
        ? described({
            accountId: "acc-1",
            identity: { email: "work@example.com", plan: "Max" },
          })
        : described({ identity: { state: "signed-out", email: null } }),
    );
    mount(bridge);
    const group = await screen.findByRole("radiogroup", {
      name: "Codex accounts",
    });
    await waitFor(() => expect(group).toHaveTextContent("work@example.com"));
    const rows = [...group.children] as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("This computer's login");
    expect(rows[0]).toHaveTextContent("Not signed in");
    expect(rows[1]).toHaveTextContent("work@example.com");
    expect(rows[1]).toHaveTextContent("Max");
    expect(rows[1]).toHaveTextContent("Signed in");
    expect(group.textContent).not.toMatch(
      /native profile|credential|inherited|policy|routing/i,
    );
    expect(
      screen.getByRole("radio", {
        name: "Use this computer's Codex login for new sessions",
      }),
    ).toBeChecked();
    // Asked for the computer's login and for the account, each once.
    const asked = bridge.callsTo("provider.describe");
    expect(asked).toHaveLength(2);
    expect(asked).toEqual(
      expect.arrayContaining([
        { provider: "codex", accountId: null, refresh: false },
        { provider: "codex", accountId: "acc-1", refresh: false },
      ]),
    );
  });

  test("has no serious accessibility violations, with the dialog open too", async () => {
    const { bridge } = accountsBridge([WORK, PERSONAL]);
    const user = userEvent.setup();
    const { container } = mount(bridge);
    await screen.findByRole("radio", { name: "Use Work for new sessions" });
    await user.click(screen.getByText("Advanced"));
    const serious = async (root: HTMLElement) =>
      (
        await axe.run(root, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
        })
      ).violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      );
    expect(await serious(container)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Add an account",
    });
    expect(await serious(dialog)).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    expect(await serious(dialog)).toEqual([]);
  });

  test("says plainly when a harness cannot report who is signed in", async () => {
    const { bridge } = accountsBridge([]);
    bridge.on(
      "provider.describe",
      described({
        provider: "opencode",
        identity: {
          state: "unknown",
          method: null,
          email: null,
          plan: null,
          detail: "OpenCode does not report who is signed in.",
        },
      }),
    );
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByRole("tab", { name: /OpenCode/ }));
    expect(await screen.findByText("Can't tell")).toBeInTheDocument();
    expect(
      screen.getByText("OpenCode does not report who is signed in."),
    ).toBeInTheDocument();
  });

  test("choosing an account's radio pins it; choosing the computer's login returns to its own", async () => {
    const { bridge } = accountsBridge([WORK], policy("inherited"));
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("radio", { name: "Use Work for new sessions" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        provider: "codex",
        mode: "pinned",
        accountId: "acc-1",
        revision: 7,
      }),
    );
    expect(
      await screen.findByRole("radio", { name: "Use Work for new sessions" }),
    ).toBeChecked();
    await user.click(
      screen.getByRole("radio", {
        name: "Use this computer's Codex login for new sessions",
      }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[1]).toMatchObject({
        mode: "inherited",
        accountId: null,
        revision: 8,
      }),
    );
  });

  test("with two accounts, 'When it runs out' sets the rotation and the rows stop showing radios", async () => {
    const { bridge } = accountsBridge([WORK, PERSONAL], policy("inherited"));
    const user = userEvent.setup();
    mount(bridge);
    await user.selectOptions(
      await screen.findByLabelText("When it runs out"),
      "Switch to the next account",
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        provider: "codex",
        mode: "priority",
        accountId: null,
        order: ["acc-1", "acc-2"],
        revision: 7,
      }),
    );
    const group = await screen.findByRole("list", { name: "Codex accounts" });
    expect(within(group).queryByRole("radio")).not.toBeInTheDocument();
    expect(group).toHaveTextContent("Not used");
    expect(
      screen.getByText(
        /Work and Personal take part; this computer's login does not\./,
      ),
    ).toBeInTheDocument();
    // Order is changed in the list itself.
    await user.click(screen.getByRole("button", { name: "Move Personal up" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[1]).toMatchObject({
        mode: "priority",
        order: ["acc-2", "acc-1"],
        revision: 8,
      }),
    );
  });

  test("the account in use stays first when switching is turned on", async () => {
    const { bridge } = accountsBridge(
      [WORK, PERSONAL],
      policy("pinned", { accountId: "acc-2", order: ["acc-1", "acc-2"] }),
    );
    const user = userEvent.setup();
    mount(bridge);
    await user.selectOptions(
      await screen.findByLabelText("When it runs out"),
      "Switch to the next account",
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        mode: "priority",
        order: ["acc-2", "acc-1"],
      }),
    );
  });

  test("a rotation lists accounts in order and 'Stay on this account' goes back to a pin", async () => {
    const { bridge } = accountsBridge(
      [WORK, PERSONAL],
      policy("priority", { order: ["acc-2", "acc-1"], revision: 5 }),
    );
    const user = userEvent.setup();
    mount(bridge);
    const group = await screen.findByRole("list", { name: "Codex accounts" });
    const rows = within(group).getAllByRole("listitem");
    expect(rows[1]).toHaveTextContent("Personal");
    expect(rows[2]).toHaveTextContent("Work");
    await user.selectOptions(
      screen.getByLabelText("When it runs out"),
      "Stay on this account",
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        mode: "pinned",
        accountId: "acc-2",
        revision: 5,
      }),
    );
  });

  test("the rotation control needs two accounts that are on", async () => {
    const { bridge } = accountsBridge([
      WORK,
      account("acc-2", "Off", {}, { enabled: false }),
    ]);
    mount(bridge);
    await screen.findByRole("radio", { name: "Use Work for new sessions" });
    expect(screen.queryByLabelText("When it runs out")).not.toBeInTheDocument();
  });

  test("a stale policy revision is shown, not hidden", async () => {
    const { bridge } = accountsBridge([WORK]);
    bridge.fail("provider.accounts.policy", {
      code: "LZ-REVISION-CONFLICT",
      message: "the account policy changed in another window",
    });
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("radio", { name: "Use Work for new sessions" }),
    );
    expect(
      await screen.findByText("the account policy changed in another window"),
    ).toBeInTheDocument();
  });

  test("Advanced holds pooling, reserves, the test and a refresh", async () => {
    const key = account(
      "acc-key",
      "CI key",
      {
        hasSecret: true,
        reserveEnforceable: false,
        reserveReason: "no quota window is reported",
      },
      {
        credentialKind: "api-key",
        credentialEnvironment: "OPENAI_API_KEY",
        apiProtocol: "responses",
      },
    );
    const { bridge } = accountsBridge([WORK, key]);
    bridge.on("provider.accounts.preferences", { ok: true });
    const user = userEvent.setup();
    mount(bridge);
    await screen.findByRole("radio", { name: "Use Work for new sessions" });
    // Collapsed until asked for.
    const advanced = screen.getByText("Advanced").closest("details")!;
    expect(advanced.open).toBe(false);
    await user.click(screen.getByText("Advanced"));
    expect(advanced.open).toBe(true);

    await user.selectOptions(screen.getByLabelText("Reserve for Work"), "20");
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.preferences")[0]).toMatchObject({
        id: "acc-1",
        expectedRevision: 2,
        reservePercent: 20,
      }),
    );
    const blocked = screen.getByLabelText("Reserve for CI key");
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAttribute("title", "no quota window is reported");

    await user.click(screen.getByRole("switch", { name: "Pool API keys" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        mode: "api-pool",
        accountId: null,
        revision: 7,
      }),
    );

    const before = bridge.callsTo("provider.describe").length;
    await user.click(
      screen.getByRole("button", { name: "Refresh account info" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.describe").length).toBeGreaterThan(
        before,
      ),
    );
    expect(
      bridge
        .callsTo("provider.describe")
        .filter((call) => (call as { refresh: boolean }).refresh),
    ).toHaveLength(3);
  });

  test("pooling is not offered to a harness that cannot pool", async () => {
    const { bridge } = accountsBridge([]);
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("tab", { name: /GitHub Copilot/ }),
    );
    // Open the disclosure first: a closed one hides the switch from any query.
    await user.click(screen.getByText("Advanced"));
    expect(screen.getByText("Advanced").closest("details")!.open).toBe(true);
    expect(
      screen.getByRole("button", { name: "Refresh account info" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("switch", { name: "Pool API keys" }),
    ).not.toBeInTheDocument();
  });

  test("the connection is tested only on click, with a model from the list", async () => {
    const { bridge } = accountsBridge([]);
    bridge.on("provider.accounts.verify", {
      modelAnswered: true,
      routeVerified: true,
    });
    const user = userEvent.setup();
    mount(bridge);
    await screen.findByRole("heading", { name: "Accounts" });
    await user.click(screen.getByText("Advanced"));
    expect(bridge.callsTo("provider.accounts.verify")).toHaveLength(0);
    await user.click(
      screen.getByRole("button", { name: "Test the connection" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("uses a little of your quota");
    expect(bridge.callsTo("provider.accounts.verify")).toHaveLength(0);
    const picker = await within(dialog).findByLabelText("Verification model");
    await within(picker).findByRole("option", { name: /GPT-6.2 Sol/ });
    await user.selectOptions(picker, "gpt-6.2-sol");
    await user.click(
      within(dialog).getByRole("button", { name: "Send one prompt" }),
    );
    expect(await screen.findByText("Connection works")).toBeInTheDocument();
    expect(bridge.callsTo("provider.accounts.verify")[0]).toMatchObject({
      provider: "codex",
      model: "gpt-6.2-sol",
    });
  });

  test("a test through a pinned account offers that account's models", async () => {
    const { bridge } = accountsBridge(
      [WORK],
      policy("pinned", { accountId: "acc-1" }),
    );
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId === "acc-1"
        ? described({
            accountId: "acc-1",
            models: [model("work-only-model", "Work only")],
          })
        : described(),
    );
    const user = userEvent.setup();
    mount(bridge);
    await screen.findByRole("heading", { name: "Accounts" });
    await user.click(screen.getByText("Advanced"));
    await user.click(
      screen.getByRole("button", { name: "Test the connection" }),
    );
    const dialog = await screen.findByRole("dialog");
    const picker = await within(dialog).findByLabelText("Verification model");
    await within(picker).findByRole("option", { name: /Work only/ });
    expect(
      within(picker).queryByRole("option", { name: /GPT-6.2 Sol/ }),
    ).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("login on this computer");
  });

  test("a test that may go through several accounts says its list is only this computer's login", async () => {
    const { bridge } = accountsBridge(
      [WORK, PERSONAL],
      policy("priority", { order: ["acc-1", "acc-2"] }),
    );
    const user = userEvent.setup();
    mount(bridge);
    await screen.findByRole("heading", { name: "Accounts" });
    await user.click(screen.getByText("Advanced"));
    await user.click(
      screen.getByRole("button", { name: "Test the connection" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "The list shows the login on this computer",
    );
    // Typing a model ID stays possible.
    const picker = await within(dialog).findByLabelText("Verification model");
    await within(picker).findByRole("option", { name: /GPT-6.2 Sol/ });
    expect(
      within(picker).getByRole("option", { name: "Other model ID…" }),
    ).toBeInTheDocument();
  });

  test("removing asks first and names the account", async () => {
    const { bridge } = accountsBridge([WORK]);
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("button", { name: "More for Work" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(bridge.callsTo("provider.accounts.remove")).toHaveLength(0);
    const dialog = await screen.findByRole("dialog", { name: "Remove Work?" });
    await user.click(
      within(dialog).getByRole("button", { name: "Remove Work" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.remove")[0]).toMatchObject({
        id: "acc-1",
        expectedRevision: 2,
      }),
    );
  });

  test("renaming sends the new label with the account's revision", async () => {
    const { bridge } = accountsBridge([WORK]);
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("button", { name: "More for Work" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));
    const input = screen.getByLabelText("New name for Work");
    await user.clear(input);
    await user.type(input, "Office");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[0]).toMatchObject({
        spec: { id: "acc-1", label: "Office" },
        expectedRevision: 2,
      }),
    );
  });

  test("replacing a key sends it with the revision and clears the field", async () => {
    const key = account(
      "acc-key",
      "CI key",
      { revision: 4, hasSecret: true },
      {
        credentialKind: "api-key",
        credentialEnvironment: "OPENAI_API_KEY",
        apiProtocol: "responses",
      },
    );
    const { bridge } = accountsBridge([key]);
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("button", { name: "More for CI key" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Replace key" }));
    const input = screen.getByLabelText("New key for CI key");
    await user.type(input, "replacement-key");
    await user.click(screen.getByRole("button", { name: "Save new key" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[0]).toMatchObject({
        spec: key.spec,
        expectedRevision: 4,
        secret: "replacement-key",
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByLabelText("New key for CI key"),
      ).not.toBeInTheDocument(),
    );
  });

  test("replacing a key asks about that login again and ignores an answer from before", async () => {
    const key = account(
      "acc-key",
      "CI key",
      { revision: 4, hasSecret: true },
      {
        credentialKind: "api-key",
        credentialEnvironment: "OPENAI_API_KEY",
        apiProtocol: "responses",
      },
    );
    const { bridge } = accountsBridge([key]);
    let releaseOld: () => void = () => undefined;
    const old = new Promise<void>((resolve) => (releaseOld = resolve));
    bridge.on("provider.describe", async (params: unknown) => {
      const { accountId, refresh } = params as {
        accountId: string | null;
        refresh: boolean;
      };
      if (accountId !== "acc-key") return described();
      // The first look, made for the key that is being replaced, is slow.
      if (!refresh) {
        await old;
        return described({
          accountId,
          identity: {
            state: "action-needed",
            method: "api-key",
            email: null,
            plan: null,
            detail: "Rejected (401).",
          },
        });
      }
      return described({
        accountId,
        identity: { method: "api-key", email: null, plan: null },
      });
    });
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("button", { name: "More for CI key" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Replace key" }));
    await user.type(screen.getByLabelText("New key for CI key"), "good-key");
    await user.click(screen.getByRole("button", { name: "Save new key" }));
    await waitFor(() =>
      expect(
        (bridge.callsTo("provider.describe") as { refresh: boolean }[]).some(
          (call) => call.refresh,
        ),
      ).toBe(true),
    );
    await act(async () => {
      releaseOld();
      await old;
    });
    const group = screen.getByRole("radiogroup", { name: "Codex accounts" });
    await waitFor(() =>
      expect(group.textContent?.match(/Signed in/g)).toHaveLength(2),
    );
    expect(group).not.toHaveTextContent("Needs attention");
  });

  test("a rename that finishes late does not clear a key form opened meanwhile", async () => {
    const key = account(
      "acc-key",
      "CI key",
      { revision: 4, hasSecret: true },
      { credentialKind: "api-key", credentialEnvironment: "OPENAI_API_KEY" },
    );
    const { bridge } = accountsBridge([key]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    bridge.on("provider.accounts.put", async () => {
      await gate;
      return key;
    });
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("button", { name: "More for CI key" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));
    await user.type(screen.getByLabelText("New name for CI key"), "!");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")).toHaveLength(1),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "More for CI key" }));
    await user.click(screen.getByRole("menuitem", { name: "Replace key" }));
    await user.type(screen.getByLabelText("New key for CI key"), "typed-key");
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.list").length).toBeGreaterThan(
        1,
      ),
    );
    expect(screen.getByLabelText("New key for CI key")).toHaveValue(
      "typed-key",
    );
  });

  test("a description from before a key was replaced is never used after it", async () => {
    const bridge = createFakeBridge();
    let releaseOld: (value: unknown) => void = () => undefined;
    const answers = [
      () => new Promise((resolve) => (releaseOld = resolve)),
      () =>
        Promise.reject({
          code: "LZ-DESKTOP-DAEMON-OFFLINE",
          message: "offline",
        }),
    ];
    bridge.on("provider.describe", () => answers.shift()!());
    // The old key's description is in the cache, and its check is still out.
    const first = describeProvider(bridge, "codex", "acc-1");
    forgetDescription(bridge, "codex", "acc-1");
    const second = await describeProvider(bridge, "codex", "acc-1", true);
    // The check for the new key is its own request, and its failure stands alone.
    expect(bridge.callsTo("provider.describe")).toHaveLength(2);
    expect(second.data).toBeNull();
    expect(second.error).toMatchObject({ code: "LZ-DESKTOP-DAEMON-OFFLINE" });
    releaseOld(described());
    expect((await first).data).not.toBeNull();
  });

  test("an account that needs signing in again opens the provider's sign-in and checks it", async () => {
    const { bridge } = accountsBridge([WORK]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId === "acc-1"
        ? described({
            identity: { state: "signed-out", email: null, plan: null },
          })
        : described(),
    );
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    expect(
      await screen.findByText("Sign in from your browser"),
    ).toBeInTheDocument();
    expect(bridge.callsTo("provider.accounts.login")[0]).toMatchObject({
      id: "acc-1",
      expectedRevision: 2,
    });
  });
});

describe("Add account", () => {
  async function openAdd(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole("button", { name: "Add account" }),
    );
    return screen.findByRole("dialog", { name: "Add an account" });
  }

  test("asks how it will be used and names the real products", async () => {
    const { bridge } = accountsBridge([]);
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await openAdd(user);
    expect(dialog).toHaveTextContent("How do you want to use it?");
    expect(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    ).toHaveTextContent("ChatGPT plan");
    await user.selectOptions(
      within(dialog).getByLabelText("Harness"),
      "claude-code",
    );
    expect(dialog).toHaveTextContent("Claude Pro or Max");
    // Antigravity has only the sign-in, so there is nothing to choose.
    await user.selectOptions(
      within(dialog).getByLabelText("Harness"),
      "antigravity",
    );
    expect(dialog).not.toHaveTextContent("How do you want to use it?");
    expect(
      within(dialog).getByRole("button", { name: "Continue" }),
    ).toBeInTheDocument();
  });

  test("a subscription sign-in runs in the dialog, polls until it knows who, and names the account after the email", async () => {
    useFakePolling();
    const { bridge } = accountsBridge([]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let polls = 0;
    const draftPolls = () =>
      bridge
        .callsTo("provider.describe")
        .filter((call) => (call as { accountId: string | null }).accountId);
    bridge.on("provider.describe", async (params: unknown) => {
      const { accountId } = params as { accountId: string | null };
      if (!accountId) return described();
      polls += 1;
      if (polls === 1) {
        await gate;
        return described({
          accountId,
          identity: { state: "signed-out", email: null, plan: null },
        });
      }
      return described({
        accountId,
        identity: { email: "dev@example.com", plan: "Plus" },
      });
    });
    const user = userEvent.setup({ delay: null });
    const { terminals } = mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    expect(
      await screen.findByText("Sign in from your browser"),
    ).toBeInTheDocument();
    expect(bridge.callsTo("provider.accounts.put")[0]).toMatchObject({
      spec: {
        provider: "codex",
        label: "Codex account 1",
        credentialKind: "native-profile",
      },
      expectedRevision: 0,
    });
    expect(bridge.callsTo("provider.accounts.login")[0]).toMatchObject({
      expectedRevision: 1,
    });
    expect(terminals.mount).toHaveBeenCalled();
    expect(
      screen.getByText("Waiting for you to finish signing in…"),
    ).toBeInTheDocument();
    expect(draftPolls()).toHaveLength(0);

    // The first ask is slow; no second one starts while it is out.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(draftPolls()).toHaveLength(1);
    expect(draftPolls()[0]).toMatchObject({ refresh: true });
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(draftPolls()).toHaveLength(2);

    expect(
      await screen.findByText("Signed in as dev@example.com, Plus"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[1]).toMatchObject({
        spec: { label: "dev@example.com" },
        expectedRevision: 1,
      }),
    );
    const useIt = within(dialog).getByRole("checkbox", {
      name: "Use it for new sessions",
    });
    expect(useIt).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        provider: "codex",
        mode: "pinned",
        revision: 7,
      }),
    );
    await waitFor(() => expect(terminals.release).toHaveBeenCalled());
    // The poll has stopped.
    const settled = draftPolls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(draftPolls()).toHaveLength(settled);
  });

  test("a name the owner typed is kept", async () => {
    useFakePolling();
    const { bridge } = accountsBridge([WORK]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId
        ? described({ identity: { email: "dev@example.com" } })
        : described(),
    );
    const user = userEvent.setup({ delay: null });
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    await user.type(
      await within(dialog).findByLabelText("Name (optional)"),
      "Side",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await screen.findByText("Signed in as dev@example.com, Pro");
    // The first account was not the first, so it is not on by default.
    expect(
      within(dialog).getByRole("checkbox", { name: "Use it for new sessions" }),
    ).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[1]).toMatchObject({
        spec: { label: "Side" },
      }),
    );
    expect(bridge.callsTo("provider.accounts.policy")).toHaveLength(0);
  });

  test("a harness that cannot say who signed in stops asking and waits for Done", async () => {
    useFakePolling();
    const { bridge } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      described({
        accountId: (params as { accountId: string | null }).accountId,
        identity: { state: "unknown", method: null, email: null, plan: null },
      }),
    );
    const user = userEvent.setup({ delay: null });
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(
      await screen.findByText(
        "Lazoo cannot check this harness's sign-in. Press Done when the terminal says you are signed in.",
      ),
    ).toBeInTheDocument();
    const asks = bridge.callsTo("provider.describe").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(bridge.callsTo("provider.describe")).toHaveLength(asks);
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeEnabled();
  });

  test("one failed check does not end the wait for a sign-in", async () => {
    useFakePolling();
    const { bridge } = accountsBridge([]);
    let asked = 0;
    bridge.on("provider.describe", (params: unknown) => {
      const { accountId } = params as { accountId: string | null };
      const unknown = accountId !== null && ++asked === 1;
      return described({
        accountId,
        identity: unknown
          ? { state: "unknown", method: null, email: null, plan: null }
          : { state: "signed-in", email: "dev@example.com", plan: "Pro" },
      });
    });
    const user = userEvent.setup({ delay: null });
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(
      await screen.findByText("Signed in as dev@example.com, Pro"),
    ).toBeInTheDocument();
  });

  test("cancelling removes the half-made account and closes the terminal", async () => {
    const { bridge } = accountsBridge([]);
    const user = userEvent.setup();
    const { terminals } = mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    await screen.findByText("Sign in from your browser");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.remove")[0]).toMatchObject({
        id: (
          bridge.callsTo("provider.accounts.put")[0] as { spec: { id: string } }
        ).spec.id,
        expectedRevision: 1,
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Add an account" }),
      ).not.toBeInTheDocument(),
    );
    expect(terminals.release).toHaveBeenCalled();
  });

  test("an API key is checked with one request and confirms how many models it opens", async () => {
    const { bridge } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId
        ? described({
            identity: { method: "api-key", email: null, plan: null },
          })
        : described(),
    );
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    await user.type(
      await within(dialog).findByLabelText("API key"),
      "sk-example",
    );
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    expect(await within(dialog).findByText("Key accepted")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("3 models are available with this key.");
    const put = bridge.callsTo("provider.accounts.put")[0] as {
      spec: Record<string, unknown>;
      secret: string;
      expectedRevision: number;
    };
    expect(put).toMatchObject({
      secret: "sk-example",
      expectedRevision: 0,
      spec: {
        label: "Codex API key",
        credentialKind: "api-key",
        credentialEnvironment: "OPENAI_API_KEY",
        apiProtocol: "responses",
      },
    });
    expect(bridge.callsTo("provider.describe").pop()).toMatchObject({
      accountId: put.spec.id,
      refresh: true,
    });
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")[0]).toMatchObject({
        mode: "pinned",
        accountId: put.spec.id,
      }),
    );
    // Nothing of the key is left for the next time the dialog opens.
    await user.click(screen.getByRole("button", { name: "Add account" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: /Use an API key/,
      }),
    );
    expect(await screen.findByLabelText("API key")).toHaveValue("");
  });

  test("a rejected key keeps the dialog open, shows why and clears the field", async () => {
    const { bridge } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId
        ? described({
            identity: {
              state: "action-needed",
              method: "api-key",
              email: null,
              plan: null,
              detail: "The provider rejected this key (401).",
            },
            models: [],
          })
        : described(),
    );
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    await user.type(
      await within(dialog).findByLabelText("API key"),
      "sk-wrong",
    );
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The provider rejected this key (401).",
    );
    expect(
      screen.getByRole("dialog", { name: "Add an account" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText("API key")).toHaveValue("");
    expect(bridge.callsTo("provider.accounts.remove")).toHaveLength(0);

    // A corrected key replaces the one saved, on the same account.
    bridge.on("provider.describe", () =>
      described({ identity: { method: "api-key", email: null, plan: null } }),
    );
    await user.type(within(dialog).getByLabelText("API key"), "sk-right");
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    expect(await within(dialog).findByText("Key accepted")).toBeInTheDocument();
    const puts = bridge.callsTo("provider.accounts.put") as {
      spec: { id: string };
      expectedRevision: number;
      secret: string;
    }[];
    expect(puts).toHaveLength(2);
    expect(puts[1]).toMatchObject({
      secret: "sk-right",
      expectedRevision: 1,
      spec: { id: puts[0]!.spec.id },
    });
  });

  test("going back from a rejected key removes the account it made", async () => {
    const { bridge } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId
        ? described({
            identity: { state: "action-needed", detail: "Rejected (401)." },
          })
        : described(),
    );
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    await user.type(
      await within(dialog).findByLabelText("API key"),
      "sk-wrong",
    );
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.remove")).toHaveLength(1),
    );
    expect(
      await within(dialog).findByText("How do you want to use it?"),
    ).toBeInTheDocument();
  });

  test("OpenCode asks which backend first, and the key follows that backend", async () => {
    const { bridge } = accountsBridge([]);
    const user = userEvent.setup();
    mount(bridge);
    await user.click(await screen.findByRole("tab", { name: /OpenCode/ }));
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    const key = await within(dialog).findByLabelText("API key");
    expect(key).toBeDisabled();
    await user.selectOptions(
      within(dialog).getByLabelText("Which backend is the key for?"),
      "anthropic",
    );
    expect(key).toBeEnabled();
    await user.type(key, "sk-ant-example");
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[0]).toMatchObject({
        spec: {
          provider: "opencode",
          label: "OpenCode API key",
          backendProvider: "anthropic",
          credentialEnvironment: "ANTHROPIC_API_KEY",
          apiProtocol: "anthropic",
        },
      }),
    );
  });

  test("a GitHub Copilot key sends no base URL", async () => {
    const { bridge } = accountsBridge([]);
    const user = userEvent.setup();
    mount(bridge);
    await user.click(
      await screen.findByRole("tab", { name: /GitHub Copilot/ }),
    );
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    expect(within(dialog).queryByLabelText("Base URL")).not.toBeInTheDocument();
    await user.type(
      await within(dialog).findByLabelText("API key"),
      "ghp-example",
    );
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[0]).toMatchObject({
        spec: { baseUrl: null, credentialEnvironment: "COPILOT_GITHUB_TOKEN" },
      }),
    );
  });

  test("a harness that needs a step from the owner says what, and lets them finish", async () => {
    useFakePolling();
    const { bridge } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      described({
        accountId: (params as { accountId: string | null }).accountId,
        identity: {
          state: "action-needed",
          email: null,
          plan: null,
          detail:
            "Open the link in the terminal to confirm your Google account.",
        },
      }),
    );
    const user = userEvent.setup({ delay: null });
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    expect(within(dialog).queryByRole("button", { name: "Done" })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(
      await within(dialog).findByText(
        "Open the link in the terminal to confirm your Google account.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeEnabled();
  });

  test("a name typed while the automatic rename is out is the one saved", async () => {
    useFakePolling();
    const { bridge, state } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      described({
        accountId: (params as { accountId: string | null }).accountId,
        identity: { email: "dev@example.com", plan: "Plus" },
      }),
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let puts = 0;
    bridge.on("provider.accounts.put", async (params: unknown) => {
      puts += 1;
      // The second save is the automatic rename to the email.
      if (puts === 2) await gate;
      const { spec, expectedRevision } = params as {
        spec: ProviderAccountRecord["spec"];
        expectedRevision: number;
      };
      const record = account(
        spec.id,
        spec.label,
        { revision: expectedRevision + 1 },
        spec,
      );
      state.accounts = [
        ...state.accounts.filter((entry) => entry.spec.id !== spec.id),
        record,
      ];
      return record;
    });
    const user = userEvent.setup({ delay: null });
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: /Sign in with your subscription/,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await screen.findByText("Signed in as dev@example.com, Plus");
    await waitFor(() => expect(puts).toBe(2));
    await user.type(within(dialog).getByLabelText("Name (optional)"), "Side");
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(100);
    });
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.put")[2]).toMatchObject({
        spec: { label: "Side" },
        expectedRevision: 2,
      }),
    );
  });

  test("Back and Cancel stop while the half-made account cannot be removed", async () => {
    const { bridge } = accountsBridge([]);
    bridge.on("provider.describe", (params: unknown) =>
      (params as { accountId: string | null }).accountId
        ? described({
            identity: { state: "action-needed", detail: "Rejected (401)." },
          })
        : described(),
    );
    let failing = true;
    bridge.on("provider.accounts.remove", () => {
      if (failing) throw { code: "LZ-ACCOUNT-STALE", message: "stale" };
      return { ok: true };
    });
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    await user.type(
      await within(dialog).findByLabelText("API key"),
      "sk-wrong",
    );
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.remove")).toHaveLength(1),
    );
    expect(within(dialog).getByLabelText("API key")).toBeInTheDocument();
    // Closing the dialog is stopped the same way.
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.remove")).toHaveLength(2),
    );
    expect(
      screen.getByRole("dialog", { name: "Add an account" }),
    ).toBeInTheDocument();
    // The same account is retried, not a second one made.
    failing = false;
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(
      await within(dialog).findByText("How do you want to use it?"),
    ).toBeInTheDocument();
    const removes = bridge.callsTo("provider.accounts.remove") as {
      id: string;
    }[];
    expect(removes).toHaveLength(3);
    expect(new Set(removes.map((call) => call.id)).size).toBe(1);
    expect(bridge.callsTo("provider.accounts.put")).toHaveLength(1);
  });

  test("the dialog stays open when new sessions could not be switched to the account", async () => {
    const { bridge } = accountsBridge([]);
    let failing = true;
    bridge.on("provider.accounts.policy", (params: unknown) => {
      if (failing) throw { code: "LZ-ACCOUNT-STALE", message: "policy moved" };
      return { ...(params as ProviderAccountPolicy), revision: 8 };
    });
    const user = userEvent.setup();
    mount(bridge);
    const dialog = await openAdd(user);
    await user.click(
      within(dialog).getByRole("button", { name: /Use an API key/ }),
    );
    await user.type(
      await within(dialog).findByLabelText("API key"),
      "sk-right",
    );
    await user.click(within(dialog).getByRole("button", { name: "Check key" }));
    await within(dialog).findByText("Key accepted");
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(bridge.callsTo("provider.accounts.policy")).toHaveLength(1),
    );
    expect(
      await within(dialog).findByRole("checkbox", {
        name: "Use it for new sessions",
      }),
    ).toBeChecked();
    expect(
      screen.getByRole("dialog", { name: "Add an account" }),
    ).toBeInTheDocument();
    failing = false;
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Add an account" }),
      ).not.toBeInTheDocument(),
    );
    expect(bridge.callsTo("provider.accounts.policy")).toHaveLength(2);
  });
});
