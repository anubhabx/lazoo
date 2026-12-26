import {
  Gauge,
  Home,
  Inbox,
  MessageSquare,
  Mic,
  PanelLeft,
  PanelRight,
  Plus,
  Puzzle,
  Search,
  Settings,
  Sparkles,
  Square,
  SquareTerminal,
  Users,
  Volume2,
  Workflow,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useAppState, useStore } from "../lib/context";
import { canArchiveChat } from "../lib/store";
import { useVoice, useVoiceState } from "../lib/voice/context";
import { useOptionalWorkflowsState } from "../lib/workflows/context";
import { Kbd, ProjectGlyph } from "./primitives";

interface Command {
  id: string;
  group: "Go to" | "Conversations" | "Terminals" | "Actions";
  label: string;
  hint?: string;
  icon: ReactNode;
  keywords?: string;
  run: () => void;
}

export function CommandPalette() {
  const store = useStore();
  const state = useAppState();
  const voice = useVoice();
  const voiceState = useVoiceState();
  const workflowsState = useOptionalWorkflowsState();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
    function onDown(event: MouseEvent) {
      if (!dialog.current?.contains(event.target as Node)) {
        store.togglePalette(false);
      }
    }
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [store]);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      {
        id: "go-home",
        group: "Go to",
        label: "Home",
        icon: <Home size={14} aria-hidden="true" />,
        run: () => {
          store.selectSpace(null);
          store.navigate({ kind: "launcher" });
        },
      },
      ...state.projects.map((project) => ({
        id: `go-project-${project.id}`,
        group: "Go to" as const,
        label: project.displayName,
        hint: "project",
        keywords: project.canonicalPath,
        icon: <ProjectGlyph name={project.displayName} size={15} />,
        run: () => store.selectSpace(project.id),
      })),
      {
        id: "go-inbox",
        group: "Go to",
        label: "Inbox",
        hint: state.inboxCounts?.unresolved
          ? `${state.inboxCounts.unresolved} need you`
          : undefined,
        icon: <Inbox size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "inbox", filter: "all" }),
      },
      {
        id: "go-workflows",
        group: "Go to",
        label: "Workflows",
        keywords: "automation schedule recurring",
        icon: <Workflow size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "workflows", id: null }),
      },
      ...(workflowsState?.document.workflows ?? []).map((workflow) => ({
        id: `go-workflow-${workflow.id}`,
        group: "Go to" as const,
        label: workflow.name,
        hint: "workflow",
        keywords: "automation schedule",
        icon: <Workflow size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "workflows", id: workflow.id }),
      })),
      {
        id: "go-settings",
        group: "Go to",
        label: "Settings",
        icon: <Settings size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "settings", section: "general" }),
      },
      {
        id: "go-employees",
        group: "Go to",
        label: "Employees",
        icon: <Users size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "settings", section: "employees" }),
      },
      {
        id: "go-accounts",
        group: "Go to",
        label: "Accounts and usage",
        keywords: "routing quota limits reserve",
        icon: <Gauge size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "settings", section: "accounts" }),
      },
      {
        id: "go-voice",
        group: "Go to",
        label: "Voice settings",
        keywords: "dictation speech microphone whisper hotkey read aloud",
        icon: <Mic size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "settings", section: "voice" }),
      },
      {
        id: "go-skills",
        group: "Go to",
        label: "Skills",
        keywords: "library harness link expose",
        icon: <Wrench size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "settings", section: "skills" }),
      },
      {
        id: "go-plugins",
        group: "Go to",
        label: "Plugins",
        keywords: "marketplace extension harness",
        icon: <Puzzle size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "settings", section: "plugins" }),
      },
      {
        id: "new-work",
        group: "Actions",
        label: "New work",
        hint: "Ctrl N",
        icon: <Plus size={14} aria-hidden="true" />,
        run: () => store.navigate({ kind: "launcher" }),
      },
      {
        id: "setup-agents",
        group: "Actions",
        label: "Set up agents",
        keywords: "team employees onboarding recommended defaults",
        icon: <Sparkles size={14} aria-hidden="true" />,
        run: () => store.openSetup(),
      },
      {
        id: "add-skills",
        group: "Actions",
        label: "Add skills",
        keywords: "install skill library skills.sh github git folder",
        icon: <Plus size={14} aria-hidden="true" />,
        run: () => store.openExtensionDialog("add-skills"),
      },
      {
        id: "install-plugin",
        group: "Actions",
        label: "Install plugin",
        keywords: "plugin marketplace harness",
        icon: <Plus size={14} aria-hidden="true" />,
        run: () => store.openExtensionDialog("install-plugin"),
      },
      {
        id: "toggle-sidebar",
        group: "Actions",
        label: state.sidebarCollapsed ? "Show sidebar" : "Hide sidebar",
        hint: "Ctrl B",
        icon: <PanelLeft size={14} aria-hidden="true" />,
        run: () => store.toggleSidebar(),
      },
    ];
    const tts = voiceState.state?.settings;
    if (tts && tts.tts.engine !== "off") {
      list.push({
        id: "read-aloud",
        group: "Actions",
        label: "Read replies aloud",
        hint: tts.readReplies ? "on" : "off",
        keywords: "speak voice tts",
        icon: <Volume2 size={14} aria-hidden="true" />,
        run: () => void voice.setReadReplies(!tts.readReplies),
      });
    }
    if (voiceState.speaking) {
      list.push({
        id: "stop-speaking",
        group: "Actions",
        label: "Stop speaking",
        hint: "Esc",
        keywords: "voice silence quiet",
        icon: <Square size={14} aria-hidden="true" />,
        run: () => voice.stopSpeaking(),
      });
    }
    const conversations = new Map(
      Object.values(state.spaceConversations)
        .flat()
        .map((row) => [row.id, row] as const),
    );
    for (const row of state.conversations?.conversations ?? []) {
      conversations.set(row.id, row);
    }
    for (const [id, row] of conversations) {
      const archived =
        Boolean(state.archivedChatTitles[id]) && canArchiveChat(row);
      list.push({
        id: `conv-${id}`,
        group: "Conversations",
        label: archived ? `${row.title} (Archived)` : row.title,
        hint: archived ? "archived" : (row.leadName ?? undefined),
        keywords: archived ? "archived" : undefined,
        icon: <MessageSquare size={14} aria-hidden="true" />,
        run: () => store.openConversation(id),
      });
    }
    for (const id of Object.keys(state.archivedChatTitles)) {
      if (conversations.has(id)) continue;
      list.push({
        id: `conv-${id}`,
        group: "Conversations",
        label: `${state.archivedChatTitles[id]} (Archived)`,
        hint: "archived",
        keywords: `${id} archived`,
        icon: <MessageSquare size={14} aria-hidden="true" />,
        run: () => store.openConversation(id),
      });
    }
    const conversation = state.conversation;
    if (conversation && state.route.kind === "conversation") {
      list.push({
        id: "focus-lead",
        group: "Terminals",
        label: `Focus ${conversation.lead.name} (main)`,
        icon: <SquareTerminal size={14} aria-hidden="true" />,
        run: () => store.focusTab("lead"),
      });
      for (const worker of conversation.workers) {
        list.push({
          id: `focus-${worker.taskId}`,
          group: "Terminals",
          label: `Focus ${worker.name ?? "worker"}`,
          hint: worker.state,
          keywords: worker.label,
          icon: <SquareTerminal size={14} aria-hidden="true" />,
          run: () => store.focusTab(worker.taskId),
        });
      }
      list.push({
        id: "toggle-details",
        group: "Actions",
        label: state.detailsOpen ? "Hide activity" : "Show activity",
        hint: "Ctrl I",
        icon: <PanelRight size={14} aria-hidden="true" />,
        run: () => store.toggleDetails(),
      });
    }
    return list;
  }, [state, store, voice, voiceState, workflowsState]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((command) =>
      `${command.label} ${command.hint ?? ""} ${command.keywords ?? ""} ${command.group}`
        .toLowerCase()
        .includes(needle),
    );
  }, [commands, query]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  const grouped = useMemo(() => {
    const order: Command["group"][] = [
      "Go to",
      "Conversations",
      "Terminals",
      "Actions",
    ];
    return order
      .map((group) => ({
        group,
        items: filtered.filter((command) => command.group === group),
      }))
      .filter((entry) => entry.items.length);
  }, [filtered]);

  function run(command: Command) {
    store.togglePalette(false);
    command.run();
  }

  function onKey(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setIndex((value) => Math.min(value + 1, filtered.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((value) => Math.max(value - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const command = filtered[index];
      if (command) run(command);
    }
  }

  const activeId = filtered[index]?.id;

  return (
    <>
      {/* Opened from the keyboard many times a day: no open or close motion. */}
      <div className="scrim" aria-hidden="true" />
      <div
        ref={dialog}
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onKeyDown={onKey}
      >
        <div className="palette__input">
          <Search size={15} aria-hidden="true" />
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={activeId ? `cmd-${activeId}` : undefined}
            aria-label="Search commands"
            placeholder="Search commands"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Kbd keys={["Esc"]} />
        </div>
        <div className="palette__list" id="palette-list" role="listbox">
          {grouped.map(({ group, items }) => (
            <div key={group}>
              <div className="palette__group">{group}</div>
              {items.map((command) => (
                <button
                  key={command.id}
                  id={`cmd-${command.id}`}
                  type="button"
                  role="option"
                  className="palette__item"
                  aria-selected={command.id === activeId}
                  onMouseEnter={() => setIndex(filtered.indexOf(command))}
                  onClick={() => run(command)}
                >
                  {command.id === activeId ? (
                    <span className="palette__highlight" />
                  ) : null}
                  <span className="row__icon">{command.icon}</span>
                  <span className="truncate">{command.label}</span>
                  {command.hint ? (
                    <span className="meta">{command.hint}</span>
                  ) : null}
                </button>
              ))}
            </div>
          ))}
          {!filtered.length ? (
            <div className="palette__group">No matches</div>
          ) : null}
        </div>
        <div className="palette__foot">
          <span>
            <Kbd keys={["↑", "↓"]} /> select
          </span>
          <span>
            <Kbd keys={["Enter"]} /> run
          </span>
          <span>
            <Kbd keys={["Esc"]} /> close
          </span>
        </div>
      </div>
    </>
  );
}
