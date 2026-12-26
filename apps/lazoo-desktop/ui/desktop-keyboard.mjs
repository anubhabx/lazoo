// The overlay and the desktop share a URL. Only the desktop has a workspace.
// Use the browser socket in this run's fresh WebView profile, never a shared port.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [profile, command] = process.argv.slice(2);
const endpoint = await readFile(
  join(profile, "EBWebView", "DevToolsActivePort"),
  "utf8",
);
const [port, path] = endpoint.trim().split(/\r?\n/);
if (
  !/^\d+$/.test(port) ||
  Number(port) < 1 ||
  Number(port) > 65535 ||
  !/^\/devtools\/browser\/[\da-f-]+$/i.test(path)
) {
  throw new Error("Invalid WebView2 browser endpoint in the test profile");
}

const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${path}`, {
  timeout: 10_000,
});
try {
  const pages = [];
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (
        page.url() === "http://tauri.localhost/" &&
        (await page.getByRole("main", { name: "Workspace" }).count()) === 1
      ) {
        pages.push(page);
      }
    }
  }
  if (pages.length !== 1) throw new Error("Expected one Lazoo test workspace");
  const [page] = pages;
  page.setDefaultTimeout(5_000);
  if (command === "inbox") {
    const search = page.getByRole("combobox", { name: "Search commands" });
    await search.pressSequentially("inbox");
    await page.getByRole("option", { name: "Inbox", exact: true }).waitFor();
    await search.press("Enter");
  } else if (["Control+k", "Escape", "Control+n"].includes(command)) {
    await page.keyboard.press(command);
  } else {
    throw new Error("Unknown desktop keyboard step");
  }
} finally {
  await browser.close();
}
