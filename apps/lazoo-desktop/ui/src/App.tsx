import { AnimatePresence, MotionConfig } from "motion/react";
import { useEffect, useMemo, useRef } from "react";

import { CommandPalette } from "./components/CommandPalette";
import { DetailsPanel } from "./components/DetailsPanel";
import { Rail } from "./components/Rail";
import { SetupDialog } from "./components/SetupDialog";
import { Titlebar } from "./components/Titlebar";
import { Toasts } from "./components/Toasts";
import { VoiceOverlay } from "./components/VoiceOverlay";
import { EASE } from "./components/primitives";
import type { Bridge } from "./lib/bridge";
import {
  BridgeProvider,
  StoreProvider,
  TerminalsProvider,
  useAppState,
  useStore,
} from "./lib/context";
import type { Store } from "./lib/store";
import { installDitherFields } from "./lib/dither";
import { TerminalManager } from "./lib/terminals";
import { VoiceController } from "./lib/voice/controller";
import { VoiceProvider } from "./lib/voice/context";
import { WorkflowsProvider } from "./lib/workflows/context";
import { WorkflowsController } from "./lib/workflows/controller";
import { ConversationPage } from "./pages/Conversation";
import { InboxPage } from "./pages/Inbox";
import { LauncherPage } from "./pages/Launcher";
import { SettingsPage } from "./pages/Settings";
import { WorkflowsPage } from "./pages/Workflows";

/** The dictation overlay is its own window; it renders the pill and nothing else. */
export function App({ store, bridge }: { store: Store; bridge: Bridge }) {
  if (bridge.window.label === "voice-overlay")
    return <VoiceOverlay bridge={bridge} />;
  return <MainApp store={store} bridge={bridge} />;
}

function MainApp({ store, bridge }: { store: Store; bridge: Bridge }) {
  const terminals = useMemo(() => new TerminalManager(bridge), [bridge]);
  const voice = useMemo(
    () => new VoiceController(bridge, store),
    [bridge, store],
  );

  useEffect(() => {
    void voice.start();
    return () => voice.dispose();
  }, [voice]);

  const workflows = useMemo(
    () => new WorkflowsController(bridge, store),
    [bridge, store],
  );
  useEffect(() => {
    void workflows.start();
    return () => workflows.dispose();
  }, [workflows]);

  // Views belong to sessions, not to the page that shows them.
  useEffect(() => {
    let synced = store.getSnapshot().sessions;
    return store.subscribe(() => {
      const { sessions } = store.getSnapshot();
      if (sessions === synced) return;
      synced = sessions;
      terminals.sync(sessions);
    });
  }, [store, terminals]);

  useEffect(() => {
    installDitherFields();
    void store.init();
    // Warm the terminal renderer after the launcher has settled.
    const warmTimer = setTimeout(() => {
      if (typeof requestIdleCallback === "function")
        requestIdleCallback(() => terminals.prewarm(), { timeout: 2000 });
    }, 1500);
    return () => {
      clearTimeout(warmTimer);
      store.dispose();
      terminals.dispose();
    };
  }, [store, terminals]);

  return (
    <StoreProvider value={store}>
      <BridgeProvider value={bridge}>
        <TerminalsProvider value={terminals}>
          <VoiceProvider value={voice}>
            <WorkflowsProvider value={workflows}>
              <MotionConfig
                reducedMotion="user"
                transition={{ duration: 0.22, ease: EASE }}
              >
                <Shell />
              </MotionConfig>
            </WorkflowsProvider>
          </VoiceProvider>
        </TerminalsProvider>
      </BridgeProvider>
    </StoreProvider>
  );
}

function Shell() {
  const store = useStore();
  const state = useAppState();
  const route = state.route;
  const shell = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Capture before shortcuts and controls navigate. Changing modality alone
    // must never replay an entrance or rerender a live terminal.
    const root = shell.current!;
    function markInput(event: Event) {
      const mode = event.type === "pointerdown" ? "pointer" : "keyboard";
      if (root.dataset.input !== mode) root.dataset.input = mode;
    }
    window.addEventListener("keydown", markInput, true);
    window.addEventListener("pointerdown", markInput, true);
    return () => {
      window.removeEventListener("keydown", markInput, true);
      window.removeEventListener("pointerdown", markInput, true);
    };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (event.ctrlKey && !event.altKey && key === "k") {
        event.preventDefault();
        store.togglePalette();
        return;
      }
      if (event.ctrlKey && !event.altKey && key === "i") {
        if (store.getSnapshot().route.kind === "conversation") {
          event.preventDefault();
          store.toggleDetails();
        }
        return;
      }
      if (event.ctrlKey && !event.altKey && key === "n") {
        event.preventDefault();
        store.navigate({ kind: "launcher" });
        return;
      }
      if (event.ctrlKey && !event.altKey && key === "b") {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.(".xterm")) return;
        event.preventDefault();
        store.toggleSidebar();
        return;
      }
      if (
        event.altKey &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        // Lazoo's history, never a terminal's: a focused native pane keeps its keys.
        const target = event.target as HTMLElement | null;
        if (target?.closest?.(".xterm")) return;
        event.preventDefault();
        if (event.key === "ArrowLeft") store.back();
        else store.forward();
        return;
      }
      if (event.key === "Escape") {
        const snapshot = store.getSnapshot();
        if (snapshot.setupOpen) return;
        if (snapshot.paletteOpen) store.togglePalette(false);
        else if (snapshot.detailsOpen) store.toggleDetails(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  const pageKey =
    route.kind === "conversation"
      ? `conversation:${route.id}`
      : route.kind === "workflows"
        ? `workflows:${route.id ?? "index"}`
        : route.kind === "settings"
          ? "settings"
          : route.kind === "launcher"
            ? `launcher:${state.spaceId ?? "home"}`
            : route.kind;

  return (
    <div
      ref={shell}
      className="shell"
      data-sidebar={state.sidebarCollapsed ? "collapsed" : "open"}
    >
      <Rail />
      <div className="main">
        <Titlebar />
        <main className="stage" aria-label="Workspace">
          <div key={pageKey} className="page-layer" data-page={route.kind}>
            {route.kind === "launcher" ? <LauncherPage /> : null}
            {route.kind === "conversation" ? <ConversationPage /> : null}
            {route.kind === "inbox" ? <InboxPage /> : null}
            {route.kind === "workflows" ? <WorkflowsPage /> : null}
            {route.kind === "settings" ? <SettingsPage /> : null}
          </div>
        </main>
        {state.detailsOpen && route.kind === "conversation" ? (
          <DetailsPanel />
        ) : null}
      </div>
      <Toasts />
      <AnimatePresence>
        {state.paletteOpen ? <CommandPalette key="palette" /> : null}
      </AnimatePresence>
      <SetupDialog />
    </div>
  );
}
