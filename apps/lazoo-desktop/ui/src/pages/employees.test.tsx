import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";

import { BridgeProvider, StoreProvider } from "../lib/context";
import type { EmployeeRecord } from "../lib/protocol";
import { Store } from "../lib/store";
import { described } from "../test/describeFixtures";
import { createFakeBridge } from "../test/fakeBridge";
import { SettingsPage } from "./Settings";

const employee: EmployeeRecord = {
  id: "emp-1",
  name: "forge",
  provider: "codex",
  role: "implementer",
  instructions: "Keep the diff small.",
  model: "gpt-6.2-sol",
  reasoningEffort: "medium",
  nativeSettings: { profile: "work" },
  authorityMode: "self-decision",
  checkoutPolicy: "isolated",
  activationPolicy: "notice-turns",
  idleTimeoutSeconds: 600,
  enabled: true,
  configurationRevision: 4,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  disabledAt: null,
};

function mount(roster: EmployeeRecord[] = [employee]) {
  const bridge = createFakeBridge();
  bridge.on("employee.list", roster);
  bridge.on("provider.list", [
    {
      provider: "codex",
      detected: true,
      executable: "x",
      discoverySource: "path",
    },
  ]);
  bridge.on("provider.describe", described());
  bridge.on("employee.update", { employee });
  bridge.on("employee.create", { employee });
  const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
  store.navigate({ kind: "settings", section: "employees" });
  render(
    <StoreProvider value={store}>
      <BridgeProvider value={bridge}>
        <SettingsPage />
      </BridgeProvider>
    </StoreProvider>,
  );
  return bridge;
}

beforeEach(() => localStorage.clear());

describe("Employees", () => {
  test("Edit opens the same form with the employee's values, and the harness is fixed", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit forge" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit forge" });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("forge");
    expect(within(dialog).getByLabelText("Role")).toHaveValue("implementer");
    expect(within(dialog).getByLabelText("Harness")).toBeDisabled();
    expect(within(dialog).getByLabelText("Model")).toHaveValue("gpt-6.2-sol");
    expect(within(dialog).getByLabelText("Reasoning effort")).toHaveValue(
      "medium",
    );
    expect(within(dialog).getByLabelText("Authority ceiling")).toHaveValue(
      "self-decision",
    );
  });

  test("saving sends employee.update with the revision and keeps what the form does not show", async () => {
    const bridge = mount();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit forge" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit forge" });
    const model = within(dialog).getByLabelText("Model");
    await within(model).findByRole("option", {
      name: "GPT-6.3 Astra · gpt-6.3-astra",
    });
    await user.selectOptions(model, "gpt-6.3-astra");
    await user.selectOptions(
      within(dialog).getByLabelText("Reasoning effort"),
      "high",
    );
    await user.selectOptions(
      within(dialog).getByLabelText("Authority ceiling"),
      "full-autonomy",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("employee.update")).toHaveLength(1),
    );
    expect(bridge.callsTo("employee.update")[0]).toEqual({
      id: "emp-1",
      expectedRevision: 4,
      name: "forge",
      role: "implementer",
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
      authorityMode: "full-autonomy",
      checkoutPolicy: "isolated",
      instructions: "Keep the diff small.",
      nativeSettings: { profile: "work" },
      activationPolicy: "notice-turns",
      idleTimeoutSeconds: 600,
      enabled: true,
      idempotencyKey: expect.any(String),
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Edit forge" }),
      ).not.toBeInTheDocument(),
    );
    expect(bridge.callsTo("employee.list").length).toBeGreaterThan(1);
  });

  test("full access is offered with a line that says what it means", async () => {
    const bridge = mount();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit forge" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit forge" });
    const help =
      /runs commands and changes any file on this computer without asking, with no sandbox/i;
    expect(within(dialog).queryByText(help)).not.toBeInTheDocument();
    await user.selectOptions(
      within(dialog).getByLabelText("Authority ceiling"),
      "Full access",
    );
    expect(within(dialog).getByText(help)).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("employee.update")[0]).toMatchObject({
        authorityMode: "full-access",
      }),
    );
  });

  test("a save that finishes late does not close another employee's form", async () => {
    const other: EmployeeRecord = { ...employee, id: "emp-2", name: "pixel" };
    const bridge = mount([employee, other]);
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    bridge.on("employee.update", async () => {
      await gate;
      return { employee };
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit forge" }));
    const first = await screen.findByRole("dialog", { name: "Edit forge" });
    await user.click(
      within(first).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("employee.update")).toHaveLength(1),
    );
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Edit pixel" }));
    await screen.findByRole("dialog", { name: "Edit pixel" });
    const loads = bridge.callsTo("employee.list").length;
    finish();
    // The save landed and the list reloaded, yet this form stays open.
    await waitFor(() =>
      expect(bridge.callsTo("employee.list").length).toBeGreaterThan(loads),
    );
    // A closing form would leave the page well within this time.
    await expect(
      waitFor(
        () =>
          expect(
            screen.queryByRole("dialog", { name: "Edit pixel" }),
          ).not.toBeInTheDocument(),
        { timeout: 600 },
      ),
    ).rejects.toThrow();
  });

  test("an employee can be edited back to the harness default", async () => {
    const bridge = mount();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit forge" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit forge" });
    const model = within(dialog).getByLabelText("Model");
    await within(model).findByRole("option", {
      name: "GPT-6.3 Astra · gpt-6.3-astra",
    });
    await user.selectOptions(model, "");
    await user.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("employee.update")[0]).toMatchObject({
        model: "",
      }),
    );
  });

  test("a new employee picks its model and effort from the harness's lists", async () => {
    const bridge = mount();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "New employee" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "New employee" });
    await user.type(within(dialog).getByLabelText("Name"), "nova");
    const model = within(dialog).getByLabelText("Model");
    await within(model).findByRole("option", {
      name: "GPT-6.3 Astra · gpt-6.3-astra",
    });
    await user.selectOptions(model, "gpt-6.3-astra");
    await user.selectOptions(
      within(dialog).getByLabelText("Reasoning effort"),
      "xhigh",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Create employee" }),
    );
    await waitFor(() =>
      expect(bridge.callsTo("employee.create")[0]).toMatchObject({
        name: "nova",
        provider: "codex",
        model: "gpt-6.3-astra",
        reasoningEffort: "xhigh",
        instructions: "",
      }),
    );
  });
});
