import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { BridgeProvider, StoreProvider } from "../lib/context";
import { Store } from "../lib/store";
import { createFakeBridge } from "../test/fakeBridge";
import { AddProjectDialog } from "./Rail";

function mount(pickFolder: () => Promise<string | null>) {
  const bridge = createFakeBridge();
  bridge.on("project.register", { project: { id: "p1" } });
  bridge.pickFolder = vi.fn(pickFolder);
  const store = new Store(bridge, { statusPollMs: 0, debounceMs: 10 });
  render(
    <StoreProvider value={store}>
      <BridgeProvider value={bridge}>
        <AddProjectDialog open onClose={() => undefined} />
      </BridgeProvider>
    </StoreProvider>,
  );
  return bridge;
}

test("a project folder is picked in Explorer and registered", async () => {
  const bridge = mount(async () => "C:\\workspace\\picked");
  await userEvent.click(screen.getByRole("button", { name: "Browse…" }));
  expect(await screen.findByLabelText("Folder")).toHaveValue(
    "C:\\workspace\\picked",
  );
  await userEvent.click(screen.getByRole("button", { name: "Add project" }));
  const call = bridge.calls.find(
    (entry) => entry.method === "project.register",
  );
  expect(call?.params).toMatchObject({
    path: "C:\\workspace\\picked",
    checkoutMode: "isolated",
  });
});

test("a folder that is not a repository is refused next to the field", async () => {
  const bridge = mount(async () => "C:\\Users\\me\\Documents");
  bridge.on("project.register", () => {
    throw {
      code: "LZ-PROJECT-INVALID",
      message: "path is not a Git repository: \\\\?\\C:\\Users\\me\\Documents",
    };
  });
  await userEvent.click(screen.getByRole("button", { name: "Browse…" }));
  await userEvent.click(screen.getByRole("button", { name: "Add project" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This folder is not a Git repository.",
  );
  await userEvent.type(screen.getByLabelText("Folder"), "x");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("cancelling keeps the typed path, and a failed picker says so", async () => {
  const bridge = mount(async () => null);
  const field = screen.getByLabelText("Folder");
  await userEvent.type(field, "C:\\typed");
  await userEvent.click(screen.getByRole("button", { name: "Browse…" }));
  expect(bridge.pickFolder).toHaveBeenCalledWith(
    "Choose a project folder",
    "C:\\typed",
  );
  expect(field).toHaveValue("C:\\typed");
  bridge.pickFolder = async () => {
    throw { code: "LZ-DESKTOP-FOLDER-PICKER", message: "No picker." };
  };
  await userEvent.click(screen.getByRole("button", { name: "Browse…" }));
  expect(await screen.findByText("No picker.")).toBeInTheDocument();
});
