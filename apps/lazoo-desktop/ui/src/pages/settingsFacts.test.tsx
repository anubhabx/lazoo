import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";

import { BridgeProvider, StoreProvider } from "../lib/context";
import { Store } from "../lib/store";
import { createFakeBridge } from "../test/fakeBridge";
import { SettingsPage } from "./Settings";

test.each(["harnesses", "memory"] as const)(
  "%s keeps long nested rows readable in a keyboard-accessible table",
  async (section) => {
    const bridge = createFakeBridge();
    const detail = "C:\\very-long-path\\" + "a".repeat(400);
    bridge.on("provider.list", []);
    bridge.on("roster.get", {
      entries: [
        { availability: "ready", availabilityReason: null },
        { availability: "blocked", availabilityReason: detail },
      ],
    });
    bridge.on("memory.policy.show", { allowedTypes: ["text"] });
    bridge.on("memory.worker.show", { configured: false });
    bridge.on("memory.queue.status", {
      jobs: [
        { state: "pending", failureMessage: null },
        { state: "failed", failureMessage: detail },
      ],
    });
    const store = new Store(bridge, { statusPollMs: 0 });
    store.navigate({ kind: "settings", section });
    render(
      <StoreProvider value={store}>
        <BridgeProvider value={bridge}>
          <SettingsPage />
        </BridgeProvider>
      </StoreProvider>,
    );
    const name = section === "memory" ? "jobs" : "entries";
    const region = await screen.findByRole("region", { name });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(within(region).getByRole("cell", { name: detail })).toBeVisible();
  },
);
