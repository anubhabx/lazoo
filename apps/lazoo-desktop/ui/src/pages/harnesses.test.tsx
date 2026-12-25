import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";

import {
  BridgeProvider,
  StoreProvider,
  TerminalsProvider,
} from "../lib/context";
import { Store } from "../lib/store";
import type { TerminalManager } from "../lib/terminals";
import { createFakeBridge } from "../test/fakeBridge";
import { SettingsPage } from "./Settings";

function mount() {
  const bridge = createFakeBridge();
  const stored = { args: ["--strict-config"], revision: 1 };
  bridge.on("provider.list", [
    {
      provider: "codex",
      detected: true,
      executable: "codex.exe",
      discoverySource: "path",
    },
  ]);
  bridge.on("roster.get", {});
  bridge.on("provider.launch.show", () => ({ provider: "codex", ...stored }));
  bridge.on("provider.launch.set", (params: unknown) => {
    const { args } = params as { args: string[] };
    if (args.includes("--yolo")) {
      throw {
        code: "LZ-LAUNCH-FLAGS-INVALID",
        message: "`--yolo` widens what the agent may do",
      };
    }
    Object.assign(stored, { args, revision: stored.revision + 1 });
    return { provider: "codex", ...stored };
  });
  const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
  store.navigate({ kind: "settings", section: "harnesses" });
  render(
    <StoreProvider value={store}>
      <BridgeProvider value={bridge}>
        <TerminalsProvider value={{} as TerminalManager}>
          <SettingsPage />
        </TerminalsProvider>
      </BridgeProvider>
    </StoreProvider>,
  );
  return bridge;
}

describe("launch flags", () => {
  test("each line is saved as one argument against the revision shown", async () => {
    const bridge = mount();
    const user = userEvent.setup();
    const field = await screen.findByRole("textbox", {
      name: "Codex launch flags",
    });
    await waitFor(() => expect(field).toHaveValue("--strict-config"));
    expect(screen.getByText(/apply from the next start/)).toBeInTheDocument();
    await user.type(field, "{Enter}--enable{Enter}  a b {Enter}{Enter}");
    const save = screen.getByRole("button", {
      name: "Save Codex launch flags",
    });
    expect(save).not.toHaveClass("btn--primary");
    await user.click(save);
    await waitFor(() =>
      expect(bridge.callsTo("provider.launch.show")).toHaveLength(2),
    );
    await user.click(save);
    expect(bridge.callsTo("provider.launch.set")).toEqual(
      [1, 2].map((expectedRevision) => ({
        provider: "codex",
        args: ["--strict-config", "--enable", "a b"],
        expectedRevision,
      })),
    );
  });

  test("a refusal is shown beside the field and what was typed stays", async () => {
    mount();
    const user = userEvent.setup();
    const field = await screen.findByRole("textbox", {
      name: "Codex launch flags",
    });
    await waitFor(() => expect(field).toHaveValue("--strict-config"));
    await user.clear(field);
    await user.type(field, "--yolo");
    await user.click(
      screen.getByRole("button", { name: "Save Codex launch flags" }),
    );
    const form = screen.getByRole("form", { name: "Codex launch flags" });
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "LZ-LAUNCH-FLAGS-INVALID: `--yolo` widens",
    );
    expect(field).toHaveValue("--yolo");
  });
});
