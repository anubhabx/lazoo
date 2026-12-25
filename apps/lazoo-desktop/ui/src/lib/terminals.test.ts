import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createFakeBridge, type FakeBridge } from "../test/fakeBridge";
import "../styles/app.css";
import type {
  EmployeeSessionRecord,
  TerminalFrame,
  TerminalRecord,
} from "./protocol";
import { TerminalManager } from "./terminals";

// jsdom has no WebGL.

// jsdom has no WebGL; a stand-in shows which terminals hold a context.
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    activate() {}
    dispose() {}
    onContextLoss() {}
  },
}));

const SESSION = "session-1";
/** One full read from the daemon; a shorter one means the history is drained. */
const FULL_READ = 64 * 1024;

let bridge: FakeBridge;
let manager: TerminalManager;

const record = (changes: Partial<TerminalRecord> = {}): TerminalRecord => ({
  id: "terminal-1",
  bootId: "boot-1",
  pid: 1,
  executable: "claude.exe",
  args: [],
  cwd: "C:\\work",
  columns: 120,
  rows: 40,
  revision: 1,
  live: true,
  exitCode: null,
  ...changes,
});

const status = (viewTerminal: TerminalRecord | null) => ({
  sessionId: SESSION,
  sessionRevision: 1,
  viewable: true,
  viewTerminal,
  terminal: null,
});

function output(data: string, start = 0): TerminalFrame {
  return {
    kind: "output",
    start,
    end: start + data.length,
    gap: false,
    live: true,
    exitCode: null,
    data: btoa(data),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** A pane of this size, without a layout engine. */
function pane(columns: number, rows: number) {
  const entry = manager.ensure(SESSION);
  vi.spyOn(entry.fit, "fit").mockImplementation(() =>
    entry.terminal.resize(columns, rows),
  );
  return entry;
}

const firstLine = () =>
  manager
    .get(SESSION)!
    .terminal.buffer.active.getLine(0)!
    .translateToString(true);

beforeEach(() => {
  localStorage.clear();
  bridge = createFakeBridge();
  manager = new TerminalManager(
    bridge,
    () => new Terminal({ allowProposedApi: true }),
  );
  bridge.on("session.terminal.status", () => status(record()));
  bridge.on("session.terminal.view", () => ({
    sessionId: SESSION,
    terminal: record(),
  }));
  bridge.on("terminal.stop", () => record({ live: false }));
  bridge.on("terminal.resize", (params: unknown) => {
    const { columns, rows, expectedRevision } = params as {
      columns: number;
      rows: number;
      expectedRevision: number;
    };
    return record({ columns, rows, revision: expectedRevision + 1 });
  });
});

afterEach(() => manager.dispose());

it("replays history at the size it was painted, then fits the pane", async () => {
  const entry = pane(138, 28);
  await manager.open(SESSION, "view", 1);
  const size = () => [entry.terminal.cols, entry.terminal.rows];
  expect(size()).toEqual([120, 40]);

  bridge.terminalFrames[0](output("x".repeat(FULL_READ)));
  manager.fit(SESSION);
  expect(size()).toEqual([120, 40]);
  expect(bridge.callsTo("terminal.resize")).toEqual([]);

  bridge.terminalFrames[0](output("tail", FULL_READ));
  await vi.waitFor(() => expect(size()).toEqual([138, 28]));
  await vi.waitFor(() =>
    expect(bridge.callsTo("terminal.resize")).toMatchObject([
      { columns: 138, rows: 28, expectedRevision: 1 },
    ]),
  );
});

it("draws output once when a status read finds the view that is still opening", async () => {
  const opened = deferred<unknown>();
  bridge.on("session.terminal.view", () => opened.promise);
  const opening = manager.open(SESSION, "view", 1);
  const reading = manager.refreshStatus(SESSION);
  opened.resolve({ sessionId: SESSION, terminal: record() });
  await Promise.all([opening, reading]);
  await manager.refreshStatus(SESSION);

  for (const frame of bridge.terminalFrames) frame(output("once"));
  await vi.waitFor(() => expect(firstLine()).toBe("once"));
});

it("stops a view that finishes opening after its conversation was left", async () => {
  const opened = deferred<unknown>();
  bridge.on("session.terminal.view", () => opened.promise);
  const opening = manager.open(SESSION, "view", 1);
  await manager.release(SESSION);
  opened.resolve({ sessionId: SESSION, terminal: record() });
  await opening;

  expect(bridge.callsTo("terminal.stop")).toMatchObject([{ id: "terminal-1" }]);
  expect(bridge.terminalFrames).toEqual([]);
  expect(manager.get(SESSION)).toBeUndefined();
});

it("sends the latest size when the pane changes during a resize", async () => {
  const entry = pane(120, 40);
  await manager.open(SESSION, "view", 1);
  bridge.terminalFrames[0](output("ready"));
  await vi.waitFor(() => expect(firstLine()).toBe("ready"));

  const first = deferred<TerminalRecord>();
  bridge.on("terminal.resize", (params: unknown) => {
    const { columns, rows, expectedRevision } = params as {
      columns: number;
      rows: number;
      expectedRevision: number;
    };
    if (expectedRevision === 1) return first.promise;
    return record({ columns, rows, revision: expectedRevision + 1 });
  });
  entry.terminal.resize(130, 30);
  await vi.waitFor(() =>
    expect(bridge.callsTo("terminal.resize")).toHaveLength(1),
  );
  entry.terminal.resize(140, 32);
  await new Promise((done) => setTimeout(done, 250));
  first.resolve(record({ columns: 130, rows: 30, revision: 2 }));

  await vi.waitFor(() =>
    expect(bridge.callsTo("terminal.resize")).toMatchObject([
      { columns: 130, rows: 30, expectedRevision: 1 },
      { columns: 140, rows: 32, expectedRevision: 2 },
    ]),
  );
});

it("closes a view whose revision moved on", async () => {
  await manager.open(SESSION, "view", 1);
  bridge.on("terminal.show", () => record({ revision: 4 }));
  bridge.on("terminal.stop", (params: unknown) => {
    if ((params as { expectedRevision: number }).expectedRevision !== 4)
      throw { code: "LZ-TERMINAL", message: "terminal revision conflict" };
    return record({ live: false });
  });
  await manager.release(SESSION);
  expect(bridge.callsTo("terminal.stop")).toMatchObject([
    { expectedRevision: 1 },
    { expectedRevision: 4 },
  ]);
});

it("resumes a view that is still live after its stream dropped", async () => {
  await manager.open(SESSION, "view", 1);
  await vi.waitFor(() =>
    expect(bridge.callsTo("session.terminal.status")).not.toHaveLength(0),
  );
  bridge.on("terminal.show", () => record());
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  bridge.terminalFrames[0]({ kind: "closed", reason: "pipe broke" });
  expect(manager.get(SESSION)!.live).toBe(false);

  await manager.refreshStatus(SESSION);
  expect(bridge.terminalFrames).toHaveLength(2);
  expect(manager.get(SESSION)!.live).toBe(true);
});

it("fits only with WebGL in place, because its cells have another width", async () => {
  const entry = pane(138, 28);
  const renderers: unknown[] = [];
  vi.mocked(entry.fit.fit).mockImplementation(() => {
    renderers.push(entry.webgl);
  });
  const container = document.body.appendChild(document.createElement("div"));
  manager.mount(SESSION, container);
  void manager.setFocused(SESSION, true);
  await vi.waitFor(() => expect(renderers).toHaveLength(1));
  expect(renderers[0]).not.toBeNull();
  container.remove();
});

const session = (id: string, state: string) =>
  ({ id, state }) as EmployeeSessionRecord;

/** A daemon with one live view per opened session. */
function daemonWithViews() {
  const live = new Map<string, TerminalRecord>();
  const idOf = (params: unknown) => (params as { id: string }).id;
  bridge.on("session.terminal.status", (params: unknown) => ({
    ...status(live.get(idOf(params)) ?? null),
    sessionId: idOf(params),
  }));
  bridge.on("session.terminal.view", (params: unknown) => {
    const terminal = record({ id: `view-of-${idOf(params)}` });
    live.set(idOf(params), terminal);
    return { sessionId: idOf(params), terminal };
  });
  bridge.on("terminal.stop", (params: unknown) => {
    live.delete(idOf(params).replace("view-of-", ""));
    return record({ live: false });
  });
}

const opened = () =>
  bridge
    .callsTo("session.terminal.view")
    .map((params) => (params as { id: string }).id);

/** Long enough for every reply the fake daemon gives. */
const settled = () => new Promise((done) => setTimeout(done, 20));

it("opens the view of every active session before any pane shows it", async () => {
  daemonWithViews();
  manager.sync([
    session("lead", "idle"),
    session("worker", "idle"),
    session("old", "suspended"),
  ]);
  await settled();
  expect(opened()).toEqual(["lead", "worker"]);
  expect(manager.get("worker")?.live).toBe(true);

  manager.sync([session("lead", "idle"), session("worker", "idle")]);
  await settled();
  expect(opened()).toHaveLength(2);
});

it("leaves a view the user closed alone until the user opens it again", async () => {
  daemonWithViews();
  manager.sync([session(SESSION, "idle")]);
  await settled();
  await manager.close(SESSION);
  manager.sync([session(SESSION, "idle")]);
  await settled();
  expect(opened()).toHaveLength(1);

  const restarted = new TerminalManager(
    bridge,
    () => new Terminal({ allowProposedApi: true }),
  );
  restarted.sync([]);
  restarted.sync([session(SESSION, "idle")]);
  await settled();
  expect(opened()).toHaveLength(1);

  await restarted.open(SESSION, "view", 1);
  expect(opened()).toHaveLength(2);
  restarted.dispose();
});

it("gives up after three failed opens, and the user can still try", async () => {
  bridge.on("session.terminal.status", () => status(null));
  bridge.fail("session.terminal.view", { code: "LZ-X", message: "no" });
  for (let round = 0; round < 3; round += 1) {
    manager.sync([session(SESSION, "idle")]);
    await settled();
  }
  expect(opened()).toHaveLength(3);
  expect(manager.get(SESSION)?.error?.code).toBe("LZ-X");

  daemonWithViews();
  await manager.open(SESSION, "view", 1);
  expect(manager.get(SESSION)?.live).toBe(true);
});

it("drops the terminal of an ended session once no pane shows it", async () => {
  daemonWithViews();
  manager.sync([session("shown", "idle"), session("hidden", "idle")]);
  await settled();
  const container = document.body.appendChild(document.createElement("div"));
  manager.mount("shown", container);
  for (const frame of bridge.terminalFrames)
    frame({ kind: "closed", reason: "exited" });

  manager.sync([session("shown", "suspended"), session("hidden", "suspended")]);
  await settled();
  expect(manager.get("shown")).toBeDefined();
  expect(manager.get("hidden")).toBeUndefined();

  container.remove();
  manager.sync([session("shown", "suspended")]);
  await settled();
  expect(manager.get("shown")).toBeUndefined();
});

it("gives a WebGL context only to the pane on screen", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  manager.mount(SESSION, container);
  expect(manager.get(SESSION)?.webgl).toBeNull();
  await manager.setFocused(SESSION, true);
  expect(manager.get(SESSION)?.webgl).not.toBeNull();
  await manager.setFocused(SESSION, false);
  expect(manager.get(SESSION)?.webgl).toBeNull();
  container.remove();
});

it("keeps the space around a terminal on the terminal, where fitting subtracts it", () => {
  const host = document.createElement("div");
  host.className = "terminal-host";
  const terminal = host.appendChild(document.createElement("div"));
  terminal.className = "xterm";
  document.body.append(host);
  // The fit addon reads the host's full width, so padding here would add columns that do not fit.
  expect(parseInt(getComputedStyle(host).paddingRight) || 0).toBe(0);
  expect(getComputedStyle(terminal).paddingRight).toBe("6px");
  host.remove();
});

it("shows only the new terminal when a pane moves on to another session", () => {
  const container = document.body.appendChild(document.createElement("div"));
  manager.mount(SESSION, container);
  manager.mount("session-2", container);
  const next = manager.get("session-2")!.terminal.element;
  expect([...container.children]).toEqual([next]);
  manager.mount(SESSION, container);
  const first = manager.get(SESSION)!.terminal.element;
  expect([...container.children]).toEqual([first]);
  container.remove();
});
