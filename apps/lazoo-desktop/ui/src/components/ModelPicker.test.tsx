import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test } from "vitest";

import { BridgeProvider, StoreProvider } from "../lib/context";
import { Store } from "../lib/store";
import { createFakeBridge, type FakeBridge } from "../test/fakeBridge";
import { CODEX_MODELS, described, model } from "../test/describeFixtures";
import { EffortPicker, ModelPicker } from "./ModelPicker";
import { SetupDialog } from "./SetupDialog";

function Harness({
  bridge,
  provider = "codex",
  initial = "",
  effort = "",
}: {
  bridge: FakeBridge;
  provider?: string;
  initial?: string;
  effort?: string;
}) {
  const [value, setValue] = useState(initial);
  const [level, setLevel] = useState(effort);
  return (
    <BridgeProvider value={bridge}>
      <label htmlFor="m">Model</label>
      <ModelPicker
        id="m"
        provider={provider}
        value={value}
        onChange={setValue}
      />
      <label htmlFor="e">Effort</label>
      <EffortPicker
        id="e"
        provider={provider}
        model={value}
        value={level}
        onChange={setLevel}
      />
      <output data-testid="chosen">{`${value}|${level}`}</output>
    </BridgeProvider>
  );
}

function bridgeWith(result: unknown) {
  const bridge = createFakeBridge();
  bridge.on("provider.describe", result);
  return bridge;
}

const optionNames = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

describe("ModelPicker", () => {
  test("offers the harness default, current models, an older group and Other", async () => {
    render(<Harness bridge={bridgeWith(described())} />);
    const select = await screen.findByLabelText("Model");
    await waitFor(() => expect(optionNames(select)).toHaveLength(5));
    expect(optionNames(select)).toEqual([
      "Harness default (GPT-6.3 Astra)",
      "GPT-6.3 Astra · gpt-6.3-astra",
      "GPT-6.2 Sol · gpt-6.2-sol",
      "GPT-6.1 Terra · gpt-6.1-terra",
      "Other model ID…",
    ]);
    const older = within(select).getByRole("group", { name: "Older models" });
    expect(within(older).getAllByRole("option")).toHaveLength(1);
    expect(
      within(older).getByRole("option", { name: /GPT-6.1 Terra/ }),
    ).toBeInTheDocument();
  });

  test("groups by backend when the harness reports one", async () => {
    const bridge = bridgeWith(
      described({
        provider: "opencode",
        models: [
          model("openai/gpt-6.3-astra", "GPT-6.3 Astra", { group: "openai" }),
          model("anthropic/claude-sonnet-5-5", "Sonnet 5.5", {
            group: "anthropic",
          }),
        ],
      }),
    );
    render(<Harness bridge={bridge} provider="opencode" />);
    const select = await screen.findByLabelText("Model");
    expect(
      await within(select).findByRole("group", { name: "openai" }),
    ).toBeInTheDocument();
    expect(
      within(select).getByRole("group", { name: "anthropic" }),
    ).toBeInTheDocument();
    expect(
      within(select).queryByRole("group", { name: "Older models" }),
    ).not.toBeInTheDocument();
  });

  test("chooses a model and reports its id", async () => {
    const user = userEvent.setup();
    render(<Harness bridge={bridgeWith(described())} />);
    const select = await screen.findByLabelText("Model");
    await waitFor(() => expect(optionNames(select)).toHaveLength(5));
    await user.selectOptions(select, "gpt-6.2-sol");
    expect(screen.getByTestId("chosen")).toHaveTextContent("gpt-6.2-sol|");
  });

  test("a saved model the login does not offer stays selected and is marked once loaded", async () => {
    render(<Harness bridge={bridgeWith(described())} initial="gpt-5.4" />);
    const select = await screen.findByLabelText("Model");
    // Before the list arrives it is shown as it was saved.
    expect(select).toHaveValue("gpt-5.4");
    expect(
      await within(select).findByRole("option", {
        name: "gpt-5.4 (not offered by this login)",
      }),
    ).toBeInTheDocument();
    expect(select).toHaveValue("gpt-5.4");
  });

  test("Other model ID swaps in a text input, with a way back to the list", async () => {
    const user = userEvent.setup();
    render(<Harness bridge={bridgeWith(described())} />);
    const select = await screen.findByLabelText("Model");
    await waitFor(() => expect(optionNames(select)).toHaveLength(5));
    await user.selectOptions(select, "Other model ID…");
    const input = await screen.findByLabelText("Model");
    expect(input.tagName).toBe("INPUT");
    await waitFor(() => expect(input).toHaveFocus());
    await user.type(input, "my-model");
    expect(screen.getByTestId("chosen")).toHaveTextContent("my-model|");
    await user.click(
      screen.getByRole("button", { name: "Choose from the list" }),
    );
    const back = await screen.findByLabelText("Model");
    expect(back.tagName).toBe("SELECT");
    expect(back).toHaveValue("my-model");
    expect(
      within(back).getByRole("option", {
        name: "my-model (not offered by this login)",
      }),
    ).toBeInTheDocument();
  });

  test("while loading it says so and typing an ID is still possible", async () => {
    const bridge = createFakeBridge();
    bridge.on("provider.describe", () => new Promise(() => undefined));
    const user = userEvent.setup();
    render(<Harness bridge={bridge} />);
    expect(await screen.findByText("Loading models…")).toBeInTheDocument();
    const select = screen.getByLabelText("Model");
    expect(select).toBeEnabled();
    await user.selectOptions(select, "Other model ID…");
    await user.type(await screen.findByLabelText("Model"), "typed-id");
    expect(screen.getByTestId("chosen")).toHaveTextContent("typed-id|");
  });

  test("a failed list is reported and an ID can be typed", async () => {
    const bridge = createFakeBridge();
    bridge.fail("provider.describe", {
      code: "LZ-PROVIDER-DESCRIBE",
      message: "no",
    });
    const user = userEvent.setup();
    render(<Harness bridge={bridge} />);
    expect(
      await screen.findByText(/Could not load the model list \(LZ-PROVIDER/),
    ).toBeInTheDocument();
    const input = screen.getByLabelText("Model");
    expect(input.tagName).toBe("INPUT");
    await user.type(input, "typed-id");
    expect(screen.getByTestId("chosen")).toHaveTextContent("typed-id|");
  });

  test("a failed lookup hands keyboard focus to the input that replaces the select", async () => {
    let fail!: (failure: unknown) => void;
    const bridge = createFakeBridge();
    bridge.on(
      "provider.describe",
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    render(<Harness bridge={bridge} />);
    const select = await screen.findByLabelText("Model");
    select.focus();
    expect(select).toHaveFocus();
    await act(async () =>
      fail({ code: "LZ-PROVIDER-DESCRIBE", message: "no" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Model").tagName).toBe("INPUT"),
    );
    expect(screen.getByLabelText("Model")).toHaveFocus();
  });

  test("a failed lookup leaves focus alone when the user has moved on", async () => {
    let fail!: (failure: unknown) => void;
    const bridge = createFakeBridge();
    bridge.on(
      "provider.describe",
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    render(<Harness bridge={bridge} />);
    await screen.findByLabelText("Model");
    const effort = screen.getByLabelText("Effort");
    effort.focus();
    await act(async () =>
      fail({ code: "LZ-PROVIDER-DESCRIBE", message: "no" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Model").tagName).toBe("INPUT"),
    );
    expect(effort).toHaveFocus();
  });

  test("a harness that lists nothing says why and takes a typed ID", async () => {
    const bridge = bridgeWith(
      described({
        provider: "github-copilot",
        models: [],
        modelsDetail: "GitHub Copilot did not list its models.",
      }),
    );
    render(<Harness bridge={bridge} provider="github-copilot" />);
    expect(
      await screen.findByText(/GitHub Copilot did not list its models\./),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Model").tagName).toBe("INPUT");
  });

  test("pickers for one login share one request", async () => {
    const bridge = bridgeWith(described());
    render(<Harness bridge={bridge} />);
    await screen.findByLabelText("Model");
    await waitFor(() =>
      expect(screen.getByLabelText("Model")).toHaveTextContent("GPT-6.3 Astra"),
    );
    expect(bridge.callsTo("provider.describe")).toEqual([
      { provider: "codex", accountId: null, refresh: false },
    ]);
  });
});

describe("EffortPicker", () => {
  test("offers the chosen model's efforts and marks its default", async () => {
    render(<Harness bridge={bridgeWith(described())} initial="gpt-6.2-sol" />);
    const select = await screen.findByLabelText("Effort");
    await waitFor(() =>
      expect(optionNames(select)).toEqual([
        "Harness default",
        "low",
        "medium (default)",
        "high",
      ]),
    );
  });

  test("with no model chosen it uses the default model's efforts", async () => {
    // Sol is the default here; its list differs from the static Codex fallback
    // (which has xhigh), so ignoring the default model would fail this.
    const bridge = bridgeWith(
      described({
        models: CODEX_MODELS.map((entry) => ({
          ...entry,
          isDefault: entry.id === "gpt-6.2-sol",
        })),
      }),
    );
    render(<Harness bridge={bridge} />);
    const select = await screen.findByLabelText("Effort");
    await waitFor(() =>
      expect(optionNames(select)).toEqual([
        "Harness default",
        "low",
        "medium (default)",
        "high",
      ]),
    );
  });

  test("falls back to the known efforts when the harness reports none", async () => {
    const bridge = bridgeWith(
      described({ provider: "claude-code", models: [model("haiku", "Haiku")] }),
    );
    render(<Harness bridge={bridge} provider="claude-code" initial="haiku" />);
    const select = await screen.findByLabelText("Effort");
    await waitFor(() => expect(optionNames(select)).toContain("max"));
  });

  test("a saved effort the model does not list is kept and shown, not cleared on opening", async () => {
    render(
      <Harness
        bridge={bridgeWith(described())}
        initial="gpt-6.2-sol"
        effort="ultra"
      />,
    );
    const select = await screen.findByLabelText("Effort");
    await waitFor(() => expect(optionNames(select)).toContain("high"));
    expect(select).toHaveValue("ultra");
    expect(select).toHaveTextContent("ultra (not offered for this model)");
    expect(screen.getByTestId("chosen")).toHaveTextContent("gpt-6.2-sol|ultra");
  });

  test("a saved effort survives a model list that could not be read", async () => {
    const bridge = createFakeBridge();
    bridge.fail("provider.describe", {
      code: "LZ-PROVIDER-DESCRIBE",
      message: "no",
    });
    render(<Harness bridge={bridge} initial="gpt-6.2-sol" effort="ultra" />);
    await screen.findByText(/Could not load the model list/);
    expect(screen.getByLabelText("Effort")).toHaveValue("ultra");
    expect(screen.getByTestId("chosen")).toHaveTextContent("gpt-6.2-sol|ultra");
  });

  test("an effort the chosen model cannot take is reset to the harness default", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        bridge={bridgeWith(described())}
        initial="gpt-6.3-astra"
        effort="xhigh"
      />,
    );
    const select = await screen.findByLabelText("Model");
    await waitFor(() =>
      expect(screen.getByTestId("chosen")).toHaveTextContent(
        "gpt-6.3-astra|xhigh",
      ),
    );
    await user.selectOptions(select, "gpt-6.2-sol");
    await waitFor(() =>
      expect(screen.getByTestId("chosen")).toHaveTextContent("gpt-6.2-sol|"),
    );
    expect(screen.getByTestId("chosen").textContent).toBe("gpt-6.2-sol|");
  });
});

describe("Setup dialog", () => {
  test("a preset takes the newest offered version of its model, or the harness default and says so", async () => {
    const bridge = createFakeBridge();
    bridge.on("system.status", {});
    bridge.on("employee.list", []);
    bridge.on("provider.list", [
      {
        provider: "codex",
        detected: true,
        executable: "x",
        discoverySource: "path",
      },
    ]);
    bridge.on(
      "provider.describe",
      described({
        models: [
          model("gpt-6.2-astra", "GPT-6.2 Astra"),
          model("gpt-6.3-astra", "GPT-6.3 Astra"),
        ],
      }),
    );
    const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
    render(
      <StoreProvider value={store}>
        <BridgeProvider value={bridge}>
          <SetupDialog />
        </BridgeProvider>
      </StoreProvider>,
    );
    store.openSetup();
    // The presets ask for gpt-6.1-sol and gpt-6-astra; only newer Astras are offered.
    await screen.findAllByText(
      "gpt-6.1-sol is not offered by this login, so this agent uses the harness default.",
    );
    expect(screen.getByText("forge").closest("li")).toHaveTextContent(
      "default model",
    );
    const atlas = screen.getByText("atlas").closest("li")!;
    expect(atlas).toHaveTextContent("gpt-6.3-astra");
    expect(atlas).not.toHaveTextContent("not offered");
  });

  test("a replaced model drops a preset effort it cannot take, without opening the editor", async () => {
    const bridge = createFakeBridge();
    bridge.on("system.status", {});
    bridge.on("employee.list", []);
    bridge.on("provider.list", [
      {
        provider: "codex",
        detected: true,
        executable: "x",
        discoverySource: "path",
      },
    ]);
    bridge.on(
      "provider.describe",
      described({
        models: [
          model("gpt-6.2-sol", "GPT-6.2 Sol", { efforts: ["high"] }),
          model("gpt-6.3-astra", "GPT-6.3 Astra", {
            efforts: ["low", "medium", "high"],
          }),
        ],
      }),
    );
    const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
    render(
      <StoreProvider value={store}>
        <BridgeProvider value={bridge}>
          <SetupDialog />
        </BridgeProvider>
      </StoreProvider>,
    );
    store.openSetup();
    // The builder asks for gpt-6.1-sol at medium; Sol now takes only high.
    await waitFor(() =>
      expect(screen.getByText("forge").closest("li")).toHaveTextContent(
        "gpt-6.2-sol",
      ),
    );
    expect(screen.getByText("forge").closest("li")).not.toHaveTextContent(
      "medium",
    );
    // An effort the new model does take is kept.
    expect(screen.getByText("atlas").closest("li")).toHaveTextContent(
      "gpt-6.3-astra · high",
    );
  });
});
