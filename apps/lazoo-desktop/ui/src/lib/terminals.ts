// Native terminal panes: one xterm per open agent, bytes from the Rust poller,
// lifecycle through the daemon's session.terminal.* and terminal.* RPCs.

import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";

import type { Bridge, TerminalStreamHandle } from "./bridge";
import { asFailure } from "./bridge";
import { isTransient } from "./store";
import type {
  EmployeeSessionRecord,
  RpcFailure,
  SessionTerminalOpenResult,
  SessionTerminalStatusResult,
  TerminalFrame,
  TerminalRecord,
} from "./protocol";
import { decodeBase64, newKey, readStorage, writeStorage } from "./util";

export type TerminalKind = "view" | "attach";

export interface TerminalEntry {
  sessionId: string;
  kind: TerminalKind | null;
  terminal: Terminal;
  fit: FitAddon;
  webgl: WebglAddon | null;
  record: TerminalRecord | null;
  status: SessionTerminalStatusResult | null;
  statusError: RpcFailure | null;
  stream: TerminalStreamHandle | null;
  offset: number;
  live: boolean;
  exitCode: number | null;
  gap: boolean;
  opening: boolean;
  /** Counts adoptions; frames from an earlier stream are ignored. */
  generation: number;
  /** History is still being drawn at the size it was painted, so the pane must not fit yet. */
  replaying: boolean;
  resizing: boolean;
  /** The pane is on screen. */
  focused: boolean;
  /** Views opened by `sync` for this session, so one that keeps failing is left alone. */
  autoOpens: number;
  inputRefused: boolean;
  error: RpcFailure | null;
  bytes: number;
  resizeTimer: ReturnType<typeof setTimeout> | null;
}

const KEYS = "lazoo.terminal-keys";
/** The daemon's largest read (TERMINAL_OUTPUT_MAX_BYTES); a shorter one drained the history. */
const FULL_READ = 64 * 1024;
const RESIZE_ATTEMPTS = 3;
const AUTO_OPENS = 3;
const CLOSED = "lazoo.closed-views";
/** Both terminal weights. Without a real bold face the browser smears a fake one. */
const TERMINAL_FONTS = ['400 13px "IBM Plex Mono"', '600 13px "IBM Plex Mono"'];

// Mirrors design-system/tokens.css (slate, soft hues); xterm cannot read CSS variables.
export const TERMINAL_THEME = {
  background: "#171c24",
  foreground: "#dfe4ea",
  cursor: "#e8ecf1",
  cursorAccent: "#171c24",
  selectionBackground: "#3a4566",
  selectionInactiveBackground: "#2d3542",
  black: "#20262f",
  red: "#ec8b91",
  green: "#6dc9a1",
  yellow: "#d6b97d",
  blue: "#7db8f2",
  magenta: "#b7a2f0",
  cyan: "#66c3c8",
  white: "#d3d9e1",
  brightBlack: "#5a6576",
  brightRed: "#f2a5aa",
  brightGreen: "#8ed8b7",
  brightYellow: "#e3cc9c",
  brightBlue: "#a1cbf6",
  brightMagenta: "#cbbcf5",
  brightCyan: "#8dd3d7",
  brightWhite: "#f3f5f8",
};

export function createTerminal(): Terminal {
  return new Terminal({
    allowProposedApi: true,
    cursorBlink: false,
    cursorStyle: "bar",
    cursorInactiveStyle: "outline",
    fontFamily: '"IBM Plex Mono", "Cascadia Mono", Consolas, monospace',
    fontSize: 13,
    fontWeightBold: 600,
    lineHeight: 1.2,
    letterSpacing: 0,
    scrollback: 5000,
    theme: TERMINAL_THEME,
    windowsPty: { backend: "conpty" },
    minimumContrastRatio: 1,
    rescaleOverlappingGlyphs: true,
    customGlyphs: true,
  });
}

/** Holds xterm instances and their streams outside React so tabs can swap freely. */
export class TerminalManager {
  private readonly entries = new Map<string, TerminalEntry>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private keys = readStorage<Record<string, string>>(KEYS, {});
  private warm: { terminal: Terminal; host: HTMLElement } | null = null;
  /** Sessions the daemon runs now; each keeps its view mounted. */
  private active = new Set<string>();
  /** Views the user closed. They stay closed until the user opens them again. */
  private closed = new Set(readStorage<string[]>(CLOSED, []));

  constructor(
    private readonly bridge: Bridge,
    private readonly factory: () => Terminal = createTerminal,
  ) {
    void this.loadFonts();
  }

  /** A canvas never waits for a font, so glyphs drawn before it loads must be redrawn. */
  private async loadFonts() {
    if (typeof document === "undefined" || !document.fonts) return;
    await Promise.allSettled(
      TERMINAL_FONTS.map((font) => document.fonts.load(font)),
    );
    this.warm?.terminal.clearTextureAtlas();
    for (const entry of this.entries.values())
      entry.terminal.clearTextureAtlas();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = () => this.version;

  private bump() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  get(sessionId: string): TerminalEntry | undefined {
    return this.entries.get(sessionId);
  }

  ensure(sessionId: string): TerminalEntry {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const terminal = this.factory();
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    try {
      terminal.loadAddon(new Unicode11Addon());
      terminal.unicode.activeVersion = "11";
    } catch {
      // The default Unicode tables are acceptable.
    }
    const entry: TerminalEntry = {
      sessionId,
      kind: null,
      terminal,
      fit,
      webgl: null,
      record: null,
      status: null,
      statusError: null,
      stream: null,
      offset: 0,
      live: false,
      exitCode: null,
      gap: false,
      opening: false,
      generation: 0,
      replaying: false,
      resizing: false,
      focused: false,
      autoOpens: 0,
      inputRefused: false,
      error: null,
      bytes: 0,
      resizeTimer: null,
    };
    terminal.onData((data) => void this.input(entry, data));
    terminal.onBinary((data) => void this.input(entry, data));
    terminal.onResize(() => this.scheduleResize(entry));
    this.entries.set(sessionId, entry);
    this.bump();
    return entry;
  }

  /**
   * Put the xterm into a container; the instance survives re-mounting. A pane keeps its container
   * when its session is replaced, so what the last session left there goes.
   */
  mount(sessionId: string, container: HTMLElement) {
    const entry = this.ensure(sessionId);
    const element = entry.terminal.element;
    if (element) {
      if (element.parentElement !== container)
        container.replaceChildren(element);
    } else {
      container.replaceChildren();
      entry.terminal.open(container);
    }
    this.fitSoon(entry);
  }

  /**
   * Draw xterm's WebGL glyph atlas once while the app is idle. Every terminal
   * with the same options shares it, and it lives while any owner does, so a
   * hidden terminal keeps it warm and the first conversation opens without
   * the ~200 ms first-draw stall.
   */
  prewarm() {
    if (this.warm || typeof document === "undefined") return;
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    // Inert: xterm's helper textarea would otherwise trap Tab off screen.
    host.inert = true;
    host.style.cssText =
      "position:fixed;left:-10000px;top:0;width:240px;height:64px;pointer-events:none;";
    document.body.appendChild(host);
    const terminal = this.factory();
    try {
      terminal.open(host);
      terminal.loadAddon(new WebglAddon());
      terminal.write("lazoo");
    } catch {
      // Without WebGL there is nothing to warm.
    }
    this.warm = { terminal, host };
  }

  private loadWebgl(entry: TerminalEntry) {
    if (entry.webgl) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl.dispose();
        entry.webgl = null;
      });
      entry.terminal.loadAddon(webgl);
      entry.webgl = webgl;
    } catch {
      entry.webgl = null;
    }
  }

  fitSoon(entry: TerminalEntry) {
    if (typeof requestAnimationFrame !== "function") return;
    requestAnimationFrame(() => this.fitEntry(entry));
  }

  fit(sessionId: string) {
    const entry = this.entries.get(sessionId);
    if (entry) this.fitEntry(entry);
  }

  private fitEntry(entry: TerminalEntry) {
    if (entry.replaying) return;
    try {
      entry.fit.fit();
    } catch {
      // A hidden pane has no dimensions yet; the observer fits it when shown.
    }
  }

  proposeDimensions(sessionId: string): { columns: number; rows: number } {
    // A view opened behind the others gets the size of the pane on screen.
    const shown = [...this.entries.values()].find(({ focused }) => focused);
    const proposed =
      this.entries.get(sessionId)?.fit.proposeDimensions() ??
      shown?.fit.proposeDimensions();
    const columns = proposed?.cols && proposed.cols > 10 ? proposed.cols : 120;
    const rows = proposed?.rows && proposed.rows > 3 ? proposed.rows : 36;
    return { columns: Math.min(columns, 500), rows: Math.min(rows, 200) };
  }

  async refreshStatus(
    sessionId: string,
  ): Promise<SessionTerminalStatusResult | null> {
    if (sessionId.startsWith("provider-login:")) return null;
    const entry = this.ensure(sessionId);
    try {
      const status = await this.bridge.call<SessionTerminalStatusResult>(
        "session.terminal.status",
        { id: sessionId },
      );
      if (this.entries.get(sessionId) !== entry) return status;
      entry.status = status;
      entry.statusError = null;
      const live = status.viewTerminal?.live
        ? { record: status.viewTerminal, kind: "view" as const }
        : status.terminal?.live
          ? { record: status.terminal, kind: "attach" as const }
          : null;
      // An open in flight adopts its own result.
      if (live && !entry.opening)
        await this.adopt(entry, live.record, live.kind);
      else if (this.shouldOpen(entry, status)) {
        entry.autoOpens += 1;
        void this.start(sessionId, "view", status.sessionRevision);
      }
      this.bump();
      return status;
    } catch (error) {
      entry.statusError = asFailure(error);
      this.bump();
      return null;
    }
  }

  /** Attach to a terminal the daemon has live. One that already streams keeps its stream. */
  private async adopt(
    entry: TerminalEntry,
    record: TerminalRecord,
    kind: TerminalKind,
  ) {
    if (entry.live && entry.record?.id === record.id) {
      if (record.revision > entry.record.revision) entry.record = record;
      return;
    }
    const generation = ++entry.generation;
    entry.terminal.reset();
    entry.record = record;
    entry.kind = kind;
    entry.offset = 0;
    entry.live = record.live;
    entry.exitCode = record.exitCode;
    entry.gap = false;
    entry.inputRefused = false;
    entry.error = null;
    entry.bytes = 0;
    // ponytail: history painted at several sizes is replayed at the last one, so old scrollback
    // can look broken. The screen itself is right, because fitting makes the harness repaint.
    entry.replaying = record.live;
    entry.terminal.resize(record.columns, record.rows);
    await this.stopStream(entry);
    if (entry.generation === generation) await this.startStream(entry);
  }

  /** Adopt a daemon-created terminal which is not an agent session, such as provider login. */
  async adoptRecord(key: string, record: TerminalRecord) {
    const entry = this.ensure(key);
    void this.setFocused(key, true);
    await this.adopt(entry, record, "attach");
    this.bump();
  }

  private keyFor(operation: string): string {
    const existing = this.keys[operation];
    if (existing) return existing;
    const key = newKey();
    this.keys = { ...this.keys, [operation]: key };
    writeStorage(KEYS, this.keys);
    return key;
  }

  private forgetKey(operation: string) {
    if (!(operation in this.keys)) return;
    const { [operation]: _gone, ...rest } = this.keys;
    this.keys = rest;
    writeStorage(KEYS, rest);
  }

  /**
   * Mount the view of every active session, whether or not a pane shows it, and drop the
   * terminals of sessions that ended.
   */
  sync(sessions: EmployeeSessionRecord[]) {
    this.active = new Set(
      sessions.filter(({ state }) => state === "idle").map(({ id }) => id),
    );
    // An empty list may only mean that the sessions have not been read yet.
    if (sessions.length) {
      this.closed = new Set(
        [...this.closed].filter((id) => this.active.has(id)),
      );
      writeStorage(CLOSED, [...this.closed]);
    }
    for (const { sessionId, live, opening, terminal } of [
      ...this.entries.values(),
    ]) {
      // A pane on screen keeps its last picture, and a live attachment is the user's own.
      const needed =
        this.active.has(sessionId) ||
        live ||
        opening ||
        terminal.element?.isConnected;
      if (!needed) void this.release(sessionId);
    }
    for (const sessionId of this.active) {
      if (!this.ensure(sessionId).live) void this.refreshStatus(sessionId);
    }
  }

  private shouldOpen(
    entry: TerminalEntry,
    status: SessionTerminalStatusResult,
  ): boolean {
    return (
      status.viewable &&
      !status.viewOpening &&
      !entry.live &&
      !entry.opening &&
      entry.autoOpens < AUTO_OPENS &&
      this.active.has(entry.sessionId) &&
      !this.closed.has(entry.sessionId)
    );
  }

  /** The user asks for the view or attachment. */
  async open(sessionId: string, kind: TerminalKind, expectedRevision: number) {
    this.ensure(sessionId).autoOpens = 0;
    this.closed.delete(sessionId);
    writeStorage(CLOSED, [...this.closed]);
    await this.start(sessionId, kind, expectedRevision);
  }

  private async start(
    sessionId: string,
    kind: TerminalKind,
    expectedRevision: number,
    retried = false,
  ): Promise<void> {
    const entry = this.ensure(sessionId);
    if (entry.opening) return;
    entry.opening = true;
    entry.error = null;
    this.bump();
    const method =
      kind === "view" ? "session.terminal.view" : "session.terminal.attach";
    const operation = `${method}:${sessionId}`;
    const { columns, rows } = this.proposeDimensions(sessionId);
    try {
      const result = await this.bridge.call<SessionTerminalOpenResult>(method, {
        id: sessionId,
        expectedRevision,
        columns,
        rows,
        idempotencyKey: this.keyFor(operation),
      });
      if (this.entries.get(sessionId) !== entry) {
        // The conversation was left while the view opened, so nobody would ever close it.
        this.forgetKey(operation);
        if (result.terminal.live)
          await this.stopTerminal(result.terminal).catch(() => undefined);
        return;
      }
      if (!result.terminal.live) {
        // An exact replay reconciled an old, finished open: a new view needs a new key.
        this.forgetKey(operation);
        if (!retried) {
          entry.opening = false;
          return this.start(sessionId, kind, expectedRevision, true);
        }
      }
      await this.adopt(entry, result.terminal, kind);
    } catch (error) {
      const failure = asFailure(error);
      entry.error = failure;
      if (!isTransient(failure)) this.forgetKey(operation);
    } finally {
      entry.opening = false;
      this.bump();
      if (this.entries.get(sessionId) === entry)
        void this.refreshStatus(sessionId);
    }
  }

  private async startStream(entry: TerminalEntry) {
    const { record, generation } = entry;
    if (!record) return;
    try {
      const stream = await this.bridge.startTerminalStream(
        { terminalId: record.id, bootId: record.bootId, after: entry.offset },
        (frame) => {
          if (entry.generation === generation)
            this.onFrame(entry, record.id, frame);
        },
      );
      if (entry.generation !== generation) {
        await stream.stop().catch(() => undefined);
        return;
      }
      entry.stream = stream;
      // A stream starts at the visible pane's reading rate.
      if (!entry.focused) await stream.focus(false).catch(() => undefined);
    } catch (error) {
      if (entry.generation !== generation) return;
      // Not live without a stream; the next status read tries again.
      entry.live = false;
      entry.replaying = false;
      entry.error = asFailure(error);
      console.error("terminal stream start failed", entry.error);
    }
    this.bump();
  }

  private onFrame(
    entry: TerminalEntry,
    terminalId: string,
    frame: TerminalFrame,
  ) {
    if (entry.record?.id !== terminalId) return;
    if (frame.kind === "closed") {
      entry.stream = null;
      if (frame.reason !== "exited") {
        entry.error = {
          code: "LZ-DESKTOP-TERMINAL-STREAM",
          message: frame.reason,
        };
        console.error("terminal stream closed", frame.reason);
        // The ring may already be released; the record still knows how it ended.
        void this.bridge
          .call<TerminalRecord>("terminal.show", { id: terminalId })
          .then((record) => {
            if (entry.record?.id !== terminalId) return;
            entry.record = record;
            entry.exitCode = record.exitCode;
            if (!record.live && record.exitCode !== null) entry.error = null;
            this.bump();
          })
          .catch(() => undefined);
      }
      entry.live = false;
      entry.replaying = false;
      // A closed view is a finished operation: the next open needs a fresh key.
      this.forgetKey(
        `session.terminal.${entry.kind ?? "view"}:${entry.sessionId}`,
      );
      this.bump();
      return;
    }
    if (frame.gap && !entry.gap) {
      entry.gap = true;
      this.bump();
    }
    const bytes = decodeBase64(frame.data);
    entry.bytes += bytes.length;
    const { generation } = entry;
    if (entry.replaying && bytes.length < FULL_READ) {
      // Writes are parsed later, so fit only once this last piece of history is on screen.
      entry.terminal.write(bytes, () => {
        if (entry.generation !== generation) return;
        entry.replaying = false;
        this.fitEntry(entry);
      });
    } else if (bytes.length) {
      entry.terminal.write(bytes);
    }
    entry.offset = frame.end;
    const liveChanged =
      entry.live !== frame.live || entry.exitCode !== frame.exitCode;
    entry.live = frame.live;
    entry.exitCode = frame.exitCode;
    if (liveChanged) {
      if (!frame.live) {
        this.forgetKey(
          `session.terminal.${entry.kind ?? "view"}:${entry.sessionId}`,
        );
      }
      this.bump();
    }
  }

  private async stopStream(entry: TerminalEntry) {
    const stream = entry.stream;
    entry.stream = null;
    if (stream) {
      try {
        await stream.stop();
      } catch {
        // The task may already be gone.
      }
    }
  }

  /**
   * Only the pane on screen holds a WebGL context and reads at the fast rate. The context loads
   * before the pane is fitted: its cells are whole pixels wide, so another number of columns fits.
   */
  async setFocused(sessionId: string, focused: boolean) {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    entry.focused = focused;
    if (focused) this.loadWebgl(entry);
    else {
      entry.webgl?.dispose();
      entry.webgl = null;
    }
    if (!entry.stream) return;
    try {
      await entry.stream.focus(focused);
    } catch {
      // Best effort: the poller falls back to its unfocused cadence.
    }
  }

  private async input(entry: TerminalEntry, data: string) {
    const record = entry.record;
    if (!record || !entry.live || entry.inputRefused) return;
    try {
      await this.bridge.writeTerminal(record.id, record.bootId, data);
    } catch (error) {
      const failure = asFailure(error);
      if (failure.code === "LZ-TERMINAL-WRITE") {
        entry.inputRefused = true;
        this.bump();
      }
    }
  }

  private scheduleResize(entry: TerminalEntry) {
    if (entry.resizeTimer) clearTimeout(entry.resizeTimer);
    entry.resizeTimer = setTimeout(() => {
      entry.resizeTimer = null;
      void this.resize(entry);
    }, 150);
  }

  /** Bring the daemon's terminal to the pane's size, one request at a time. */
  private async resize(entry: TerminalEntry) {
    if (entry.resizing) return;
    entry.resizing = true;
    let refused = 0;
    try {
      while (refused < RESIZE_ATTEMPTS) {
        const { record } = entry;
        const { cols: columns, rows } = entry.terminal;
        if (!record || !entry.live || entry.replaying) return;
        if (record.columns === columns && record.rows === rows) return;
        try {
          const updated = await this.bridge.call<TerminalRecord>(
            "terminal.resize",
            {
              id: record.id,
              columns,
              rows,
              expectedRevision: record.revision,
              expectedBootId: record.bootId,
            },
          );
          if (entry.record?.id === record.id) entry.record = updated;
        } catch {
          refused += 1;
          await this.refreshStatus(entry.sessionId);
        }
      }
    } finally {
      entry.resizing = false;
    }
  }

  /** Stop a daemon terminal, whatever its revision has become since we last read it. */
  private async stopTerminal(record: TerminalRecord) {
    const stop = (revision: number) =>
      this.bridge.call("terminal.stop", {
        id: record.id,
        expectedRevision: revision,
        expectedBootId: record.bootId,
      });
    try {
      await stop(record.revision);
    } catch (error) {
      const current = await this.bridge.call<TerminalRecord>("terminal.show", {
        id: record.id,
      });
      if (!current.live) return;
      if (current.revision === record.revision) throw error;
      await stop(current.revision);
    }
  }

  /** Close the daemon-side view or attachment; the rendered screen stays. */
  async close(sessionId: string) {
    const entry = this.entries.get(sessionId);
    const record = entry?.record;
    if (!entry || !record) return;
    if (this.active.has(sessionId)) {
      this.closed.add(sessionId);
      writeStorage(CLOSED, [...this.closed]);
    }
    entry.generation += 1;
    entry.replaying = false;
    await this.stopStream(entry);
    try {
      await this.stopTerminal(record);
    } catch (error) {
      entry.error = asFailure(error);
    }
    entry.live = false;
    this.forgetKey(`session.terminal.${entry.kind ?? "view"}:${sessionId}`);
    this.bump();
    void this.refreshStatus(sessionId);
  }

  /** Drop the xterm instance and close the daemon-side view or attachment it opened. */
  async release(sessionId: string) {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    // Gone first, so nothing still in flight can adopt a terminal into it.
    this.entries.delete(sessionId);
    entry.generation += 1;
    await this.stopStream(entry);
    const record = entry.record;
    if (record && entry.live) {
      try {
        await this.stopTerminal(record);
      } catch {
        // The daemon may already have closed it; status reads tell the truth later.
      }
      this.forgetKey(`session.terminal.${entry.kind ?? "view"}:${sessionId}`);
    }
    if (entry.resizeTimer) clearTimeout(entry.resizeTimer);
    entry.terminal.dispose();
    this.bump();
  }

  dispose() {
    for (const sessionId of [...this.entries.keys()])
      void this.release(sessionId);
    this.warm?.terminal.dispose();
    this.warm?.host.remove();
    this.warm = null;
  }
}
