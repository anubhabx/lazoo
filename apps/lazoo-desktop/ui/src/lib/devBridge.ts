// Development only: a scripted daemon so the UI can be looked at in a browser
// (`vite dev` + `?mock=1`). Never bundled into production (guarded by DEV).

import type {
  Bridge,
  TerminalStreamHandle,
  VoiceBridge,
  WorkflowsBridge,
} from "./bridge";
import { createExtensionHandlers } from "./devExtensions";
import { TEMPLATES } from "./workflows/controller";
import type { WorkflowDocument } from "./workflows/types";
import type {
  AccountUsageBucket,
  AccountUsageResult,
  ProviderAccountPolicy,
  ProviderAccountRecord,
  ProviderAccountSpec,
  ProviderDescription,
  ProviderModel,
  UsageWindow,
  EventFrame,
  EventSummary,
  InboxItem,
  LeadCandidate,
  ProjectRecord,
  TerminalFrame,
  WorkerCard,
  WorkspaceConversationResult,
} from "./protocol";
import {
  DEFAULT_VOICE_SETTINGS,
  type OverlayUpdate,
  type VoiceState,
  type WhisperModel,
} from "./voice/types";
import {
  CONVERSATION_ID,
  SESSION_ID,
  conversation,
  conversations,
  conversationRow,
  inboxItem,
  launcher,
  leadCandidate,
  PROJECT_ID,
  project,
  status,
  terminalRecord,
  terminalStatus,
  turnRecord,
  turnSummary,
  workerCard,
} from "../test/fixtures";

export function createDevBridge(): Bridge {
  let sequence = 40;
  const listeners = new Set<(frame: EventFrame) => void>();
  const workers: WorkerCard[] = [];
  const attention: InboxItem[] = [];
  let turns = [turnSummary()];
  const trust: never[] = [];
  const liveTerminal = terminalRecord();
  // `?mock=1&fresh=1` starts with no employees to show first-run setup.
  const fresh = window.location.search.includes("fresh");
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const leads: LeadCandidate[] = fresh
    ? []
    : [
        leadCandidate(),
        leadCandidate({
          employeeId: "bbbbbbbb-0000-4000-8000-000000000001",
          name: "rune",
          provider: "claude-code",
          role: "frontend",
          model: "sonnet",
          reasoningEffort: "medium",
          availability: "idle",
        }),
        leadCandidate({
          employeeId: "bbbbbbbb-0000-4000-8000-000000000002",
          name: "kit",
          provider: "antigravity",
          role: "research",
          model: null,
          reasoningEffort: null,
        }),
      ];
  const projects: ProjectRecord[] = [
    project(),
    {
      ...project(),
      id: "44444444-4444-4444-8444-444444444445",
      canonicalPath: "C:\\workspace\\lazoo-web",
      displayName: "lazoo-web",
    },
  ];
  const projectRows = [
    conversationRow({
      id: "33333333-3333-4333-8333-333333333336",
      title: "Sidebar keyboard navigation",
      marker: "needs-attention",
      updatedAt: minutesAgo(12),
    }),
    conversationRow({
      id: "33333333-3333-4333-8333-333333333337",
      title: "Migrate settings to the new tokens",
      marker: "completed",
      lastResultAt: minutesAgo(90),
      updatedAt: minutesAgo(90),
    }),
    conversationRow({
      id: "33333333-3333-4333-8333-333333333338",
      title: "Audit bundle size",
      marker: null,
      workers: { total: 0, running: 0, waiting: 0, failed: 0, completed: 0 },
      updatedAt: minutesAgo(60 * 26),
    }),
  ];

  function emit(eventType: string) {
    sequence += 1;
    const event: EventSummary = {
      sequence,
      id: `dev-${sequence}`,
      eventType,
      payload: {},
      createdAt: new Date().toISOString(),
    };
    for (const listener of listeners) listener({ kind: "event", event });
  }

  // A little life: a worker appears, then needs an approval, then another worker finishes.
  setTimeout(() => {
    workers.push(workerCard());
    emit("task.started");
  }, 2500);
  setTimeout(() => {
    attention.push(inboxItem());
    emit("approval.requested");
  }, 5000);
  setTimeout(() => {
    workers.push(
      workerCard({
        taskId: "aaaaaaaa-0000-4000-8000-000000000002",
        employeeId: "bbbbbbbb-0000-4000-8000-000000000002",
        name: "kit",
        provider: "antigravity",
        model: null,
        label: "Audit shared temp dirs",
        state: "complete",
        stateReason: "the task reported completion",
        taskState: "completed",
        session: null,
        terminalAt: new Date().toISOString(),
        actions: [],
      }),
    );
    emit("task.completed");
  }, 8000);

  function current(): WorkspaceConversationResult {
    return conversation({
      workers: [...workers],
      attention: [...attention],
      turns,
      eventHighWater: sequence,
    });
  }

  const book = mockAccountBook();

  const handlers: Record<string, (params: Record<string, unknown>) => unknown> =
    {
      ...createExtensionHandlers(emit),
      "system.status": () => status({ eventHighWater: sequence }),
      "project.list": () => [...projects],
      "project.register": (params) => {
        const record = {
          ...project(),
          id: `44444444-4444-4444-8444-${String(projects.length).padStart(12, "0")}`,
          canonicalPath: String(params.path),
          displayName:
            (params.displayName as string | null) ??
            String(params.path).split(/[\\/]/).pop() ??
            "project",
        };
        projects.push(record);
        emit("project.registered");
        return { project: record };
      },
      "employee.create": (params) => {
        const lead = leadCandidate({
          employeeId: `cccccccc-0000-4000-8000-${String(leads.length).padStart(12, "0")}`,
          name: String(params.name),
          provider: String(params.provider),
          role: String(params.role),
          model: (params.model as string | null) || null,
          reasoningEffort: (params.reasoningEffort as string | null) || null,
          defaultAuthority:
            params.authorityMode as LeadCandidate["defaultAuthority"],
        });
        leads.push(lead);
        emit("employee.created");
        return {
          employee: { id: lead.employeeId, name: lead.name, enabled: true },
          rosterRevision: leads.length,
          eventSequence: sequence,
        };
      },
      "workspace.conversations": (params) =>
        params.projectId === PROJECT_ID
          ? { ...conversations(projectRows), projectId: PROJECT_ID }
          : params.projectId
            ? { ...conversations([]), projectId: params.projectId as string }
            : conversations([
                conversationRow(),
                conversationRow({
                  id: "33333333-3333-4333-8333-333333333334",
                  title: "add retry budget to dispatch",
                  marker: "needs-attention",
                  updatedAt: new Date(
                    Date.now() - 3 * 86_400_000,
                  ).toISOString(),
                }),
                conversationRow({
                  id: "33333333-3333-4333-8333-333333333335",
                  title: "doc pass on NEXT-SESSION",
                  marker: null,
                  updatedAt: new Date(
                    Date.now() - 12 * 86_400_000,
                  ).toISOString(),
                }),
              ]),
      "workspace.launcher": (params) =>
        launcher({
          eventHighWater: sequence,
          project:
            projects.find((entry) => entry.id === params.projectId) ?? null,
          leads: [...leads],
          rememberedLeadId: fresh ? null : (leads[0]?.employeeId ?? null),
        }),
      "workspace.conversation": () => current(),
      "inbox.counts": () => ({
        version: 1,
        counts: {
          unresolved: attention.length,
          approvals: attention.length,
          permissions: 0,
          incidents: 0,
          watching: 0,
        },
        eventHighWater: sequence,
      }),
      "inbox.list": () => ({
        version: 1,
        items: [...attention],
        counts: {
          unresolved: attention.length,
          approvals: attention.length,
          permissions: 0,
          incidents: 0,
          watching: 0,
        },
        eventHighWater: sequence,
        truncated: false,
        nextBefore: null,
      }),
      "native.trust.list": () => trust,
      "turn.show": (params) =>
        String(params.id).startsWith("wfturn-")
          ? // A workflow step's turn: finished at once so "Run now" completes in the mock.
            turnRecord({
              id: String(params.id),
              state: "completed",
              completedAt: new Date().toISOString(),
              events: [
                {
                  sequence: 1,
                  kind: "text-delta",
                  provider: "codex",
                  nativeSessionId: null,
                  nativeTurnId: null,
                  payload: {
                    text: "Yesterday: the retry budget landed and two tests were fixed. The store refactor is still in progress. Nothing needs your attention.",
                  },
                  createdAt: new Date().toISOString(),
                },
              ],
            })
          : turnRecord(),
      "session.terminal.status": (params) =>
        params.id === SESSION_ID
          ? terminalStatus({ viewTerminal: liveTerminal })
          : terminalStatus({
              sessionId: String(params.id),
              viewable: false,
              viewBlockingReason:
                "the provider does not support a native read-only view",
            }),
      "session.terminal.view": () => ({
        sessionId: SESSION_ID,
        terminal: liveTerminal,
      }),
      "terminal.resize": (params) => ({
        ...liveTerminal,
        columns: params.columns,
        rows: params.rows,
      }),
      "terminal.stop": () => ({ ...liveTerminal, live: false }),
      "approval.decide": () => {
        attention.splice(0, attention.length);
        emit("approval.decided");
        return { ok: true };
      },
      "turn.submit": (params) => {
        if (String(params.idempotencyKey).startsWith("wf-")) {
          // Workflow runs do not touch the scripted conversation.
          return {
            turn: { id: `wfturn-${(sequence += 1)}`, text: params.text },
          };
        }
        turns = [
          ...turns,
          turnSummary({
            id: `turn-${turns.length + 1}`,
            sequence: turns.length + 1,
            state: "accepted",
            createdAt: new Date().toISOString(),
          }),
        ];
        emit("turn.accepted");
        return { turn: { id: `turn-${turns.length}`, text: params.text } };
      },
      "conversation.create": () => ({ conversation: { id: CONVERSATION_ID } }),
      "conversation.rename": () => ({ ok: true }),
      "task.cancel": () => ({ ok: true }),
      "employee.list": () =>
        leads.map((lead) => ({
          id: lead.employeeId,
          name: lead.name,
          provider: lead.provider,
          role: lead.role,
          instructions: "",
          model: lead.model,
          reasoningEffort: lead.reasoningEffort,
          nativeSettings: {},
          authorityMode: lead.defaultAuthority,
          checkoutPolicy: lead.checkoutPolicy,
          activationPolicy: "manual",
          idleTimeoutSeconds: 0,
          enabled: true,
          configurationRevision: lead.configurationRevision,
          createdAt: minutesAgo(60 * 24),
          updatedAt: minutesAgo(60 * 24),
          disabledAt: null,
        })),
      "employee.update": (params) => {
        const lead = leads.find((entry) => entry.employeeId === params.id);
        if (!lead || params.expectedRevision !== lead.configurationRevision)
          throw {
            code: "LZ-REVISION-CONFLICT",
            message: "The employee changed elsewhere. Reload and try again.",
          };
        // As the daemon does: a value that is not sent stays as it was, and an
        // empty model or effort clears the override.
        const cleared = (sent: unknown, kept: string | null) =>
          sent === undefined || sent === null ? kept : (sent as string) || null;
        Object.assign(lead, {
          name: params.name ?? lead.name,
          role: params.role ?? lead.role,
          model: cleared(params.model, lead.model),
          reasoningEffort: cleared(
            params.reasoningEffort,
            lead.reasoningEffort,
          ),
          defaultAuthority: params.authorityMode ?? lead.defaultAuthority,
          checkoutPolicy: params.checkoutPolicy ?? lead.checkoutPolicy,
          configurationRevision: lead.configurationRevision + 1,
        });
        emit("employee.updated");
        return {
          employee: { id: lead.employeeId, name: lead.name, enabled: true },
          rosterRevision: leads.length,
          eventSequence: sequence,
        };
      },
      "provider.list": () => [
        {
          provider: "codex",
          detected: true,
          executable: "C:\\nvm4w\\codex.cmd",
          discoverySource: "path",
        },
        {
          provider: "claude-code",
          detected: true,
          executable: "C:\\Users\\dev\\.local\\bin\\claude.exe",
          discoverySource: "path",
        },
        {
          provider: "opencode",
          detected: false,
          executable: null,
          discoverySource: null,
        },
        {
          provider: "antigravity",
          detected: true,
          executable: "C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe",
          discoverySource: "path",
        },
        {
          provider: "github-copilot",
          detected: true,
          executable: "C:\\Program Files\\GitHub Copilot\\copilot.exe",
          discoverySource: "path",
        },
      ],
      "provider.accounts.list": () => book.list(),
      "provider.accounts.usage": (params) =>
        mockUsage(String(params.provider ?? "codex")),
      "provider.accounts.put": (params) => book.put(params),
      "provider.accounts.remove": (params) => book.remove(params),
      "provider.accounts.policy": (params) => book.policy(params),
      "provider.accounts.preferences": (params) => book.preferences(params),
      "provider.accounts.login": (params) => book.login(params),
      "provider.describe": (params) => book.describe(params),
      "provider.accounts.verify": () => ({
        modelAnswered: true,
        routeVerified: true,
      }),
      "roster.get": () => ({ revision: 3, entries: [] }),
      "native.trust.policy.show": (params) => ({
        provider: params.provider,
        autoAcceptManagedNextTime: false,
        revision: 1,
        updatedAt: new Date().toISOString(),
      }),
      "provider.launch.show": (params) => ({
        provider: params.provider,
        args: [],
        revision: 0,
      }),
      "provider.launch.set": (params) => ({
        provider: params.provider,
        args: params.args,
        revision: Number(params.expectedRevision) + 1,
      }),
      "memory.policy.show": () => ({
        retentionDays: 30,
        quotaBytes: 1073741824,
      }),
      "memory.queue.status": () => ({ pending: 0, archived: 12 }),
      "memory.worker.show": () => ({ configured: false }),
      "system.resources": () => ({
        daemon: {
          pid: 4242,
          bootId: status().bootId,
          uptimeMillis: 3_600_000,
          cpuMillis: 12_000,
          userCpuMillis: 9_000,
          kernelCpuMillis: 3_000,
          workingSetBytes: 13_631_488,
          peakWorkingSetBytes: 20_971_520,
          handleCount: 312,
          liveSessions: 1,
          sampledAt: new Date().toISOString(),
        },
      }),
      "system.budget": () => ({
        cpuCapPercent: 20,
        backgroundThrottlePercent: 15,
      }),
      "session.resources": () => ({
        sessionId: SESSION_ID,
        employeeId: "x",
        provider: "codex",
        nativeHostPid: 5151,
        activeProcesses: 3,
        totalProcesses: 5,
        cpuMillis: 48_000,
        userCpuMillis: 40_000,
        kernelCpuMillis: 8_000,
        peakProcessMemoryBytes: 180_000_000,
        peakJobMemoryBytes: 310_000_000,
        sampledAt: new Date().toISOString(),
      }),
    };

  const sample = [
    "\u001b[1;37mOpenAI Codex\u001b[0m \u001b[2mv0.165 · gpt-5.4 · C:\\workspace\\demo\\.lazoo\\worktrees\\task-9c1e\u001b[0m",
    "",
    "\u001b[2m›\u001b[0m Fix the flaky daemon test turn_retry_recovers_after_provider_timeout.",
    "",
    "• Reproduced locally in 4 of 20 runs.",
    "• Ran \u001b[1mcargo test -p lazood --test daemon turn_retry -- --test-threads=4\u001b[0m",
    "  \u001b[2m└ 4 failed · 16 passed · 38s\u001b[0m",
    "• Two tests share temp_data_root(). The second inherits a stale WAL.",
    '• Called \u001b[1mtask_delegate\u001b[0m(rune, "Reproduce across 20 runs")',
    "  \u001b[2m└ task 7f2a · accepted · claude code\u001b[0m",
    "• Waiting on ash's test run before touching the store.",
    "",
    "\u001b[2m────────────────────────────────────────────────────────\u001b[0m",
    "\u001b[2m› Viewing sub-agent · prompts and approvals go through Lazoo\u001b[0m",
  ];

  return {
    async call<T>(method: string, params: unknown = {}) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      const handler = handlers[method];
      if (!handler)
        throw {
          code: "LZ-DEV-UNSCRIPTED",
          message: `no dev handler for ${method}`,
        };
      return handler(params as Record<string, unknown>) as T;
    },
    async subscribeEvents(_after, onFrame) {
      listeners.add(onFrame);
      return async () => {
        listeners.delete(onFrame);
      };
    },
    async startTerminalStream(_args, onFrame): Promise<TerminalStreamHandle> {
      let line = 0;
      let offset = 0;
      const timer = setInterval(() => {
        if (line >= sample.length) {
          clearInterval(timer);
          return;
        }
        const text = `${sample[line]}\r\n`;
        line += 1;
        const data = btoa(unescape(encodeURIComponent(text)));
        const frame: TerminalFrame = {
          kind: "output",
          start: offset,
          end: offset + text.length,
          gap: false,
          live: true,
          exitCode: null,
          data,
        };
        offset += text.length;
        onFrame(frame);
      }, 120);
      return {
        stop: async () => clearInterval(timer),
        focus: async () => undefined,
      };
    },
    async writeTerminal() {
      return undefined;
    },
    async pickFolder() {
      return "C:\\workspace\\sample-repo";
    },
    voice: mockVoice(),
    workflows: mockWorkflows(leads[0]?.employeeId ?? null),
    window: {
      // `?mock=1&overlay=1` shows the dictation pill cycling through its states.
      label: window.location.search.includes("overlay")
        ? "voice-overlay"
        : "main",
      close: async () => undefined,
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      startDragging: async () => undefined,
      isMaximized: async () => false,
    },
  };
}

const WHISPER_BYTES: Record<WhisperModel, number> = {
  "tiny.en": 77_704_715,
  "base.en": 147_964_211,
  "small.en": 487_614_201,
  base: 147_951_465,
  small: 487_601_967,
};

/** Voice commands against in-memory state: revisions, installs, a canned transcript. */
/** In memory, with revision semantics like the desktop, seeded so the UI has something to show. */
function mockWorkflows(employeeId: string | null): WorkflowsBridge {
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const template = TEMPLATES[0]!;
  const nodes = structuredClone(template.nodes);
  for (const node of nodes) {
    if (node.kind === "agent.prompt") {
      (node.config as { employeeId: string | null }).employeeId = employeeId;
    }
  }
  const run = (
    id: string,
    startedMinutesAgo: number,
    failed: boolean,
  ): WorkflowDocument["runs"][number] => ({
    id,
    workflowId: "wf-mock-daily",
    trigger: "schedule",
    triggerNodeId: "schedule",
    status: failed ? "failed" : "succeeded",
    startedAt: minutesAgo(startedMinutesAgo),
    finishedAt: minutesAgo(startedMinutesAgo - 2),
    steps: [
      {
        nodeId: "schedule",
        status: "succeeded",
        startedAt: minutesAgo(startedMinutesAgo),
        finishedAt: minutesAgo(startedMinutesAgo),
        output: null,
        error: null,
        conversationId: null,
      },
      {
        nodeId: "agent",
        status: failed ? "failed" : "succeeded",
        startedAt: minutesAgo(startedMinutesAgo),
        finishedAt: minutesAgo(startedMinutesAgo - 2),
        output: failed
          ? null
          : "Two fixes landed; the store refactor is in progress.",
        error: failed ? "No reply within 30 minutes." : null,
        conversationId: failed ? null : CONVERSATION_ID,
      },
      ...(failed
        ? []
        : [
            {
              nodeId: "notify",
              status: "succeeded" as const,
              startedAt: minutesAgo(startedMinutesAgo - 2),
              finishedAt: minutesAgo(startedMinutesAgo - 2),
              output: "Two fixes landed; the store refactor is in progress.",
              error: null,
              conversationId: null,
            },
          ]),
    ],
  });
  let revision = 1;
  let document: unknown = {
    version: 1,
    workflows: [
      {
        id: "wf-mock-daily",
        name: template.name,
        enabled: true,
        nodes,
        edges: structuredClone(template.edges),
        createdAt: minutesAgo(60 * 24 * 3),
        updatedAt: minutesAgo(60 * 24 * 3),
      },
    ],
    runs: [
      run("run-mock-2", 60 * 24 + 5, true),
      run("run-mock-1", 60 * 48 + 5, false),
    ],
    lastFired: { "wf-mock-daily:schedule": minutesAgo(60) },
  } satisfies WorkflowDocument;
  return {
    async load() {
      return { revision, document: structuredClone(document) };
    },
    async save(next, expected) {
      if (expected !== revision) {
        throw {
          code: "LZ-WORKFLOWS-CONFLICT",
          message:
            "The workflows changed elsewhere. Reload and apply your change again.",
        };
      }
      document = structuredClone(next);
      revision += 1;
      return { revision };
    },
  };
}

function mockVoice(): VoiceBridge {
  const installed = new Set<WhisperModel>(["base.en"]);
  let binary = true;
  let revision = 1;
  let settings = structuredClone(DEFAULT_VOICE_SETTINGS);
  let keySet = false;
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const snapshot = (): VoiceState => ({
    revision,
    settings: structuredClone(settings),
    keySet,
    endpointExternal: !/^https?:\/\/(localhost|127\.|\[::1\])/.test(
      settings.endpoint.baseUrl,
    ),
    whisper: {
      binaryInstalled: binary,
      installedModels: [...installed],
      catalog: (Object.keys(WHISPER_BYTES) as WhisperModel[]).map((model) => ({
        model,
        bytes: WHISPER_BYTES[model],
        installed: installed.has(model),
      })),
    },
    hotkeyRegistered: settings.hotkey !== "",
    hotkeyError: null,
    microphoneBlocked: false,
  });
  const overlayListeners = new Set<(update: OverlayUpdate) => void>();
  if (window.location.search.includes("overlay")) {
    // A looping demo of the pill for visual checks in a plain browser.
    const send = (update: OverlayUpdate) =>
      overlayListeners.forEach((listener) => listener(update));
    let tick = 0;
    setInterval(() => {
      tick += 1;
      const phase = tick % 40;
      if (phase < 24)
        send({
          state: "recording",
          detail: null,
          level: 0.15 + 0.7 * Math.abs(Math.sin(tick / 3)),
        });
      else if (phase < 30)
        send({ state: "transcribing", detail: null, level: null });
      else if (phase < 34)
        send({ state: "done", detail: "Inserted", level: null });
      else if (phase < 38)
        send({ state: "error", detail: "Nothing heard", level: null });
      else send({ state: "hidden", detail: null, level: null });
    }, 250);
  }
  return {
    async state() {
      await wait(30);
      return snapshot();
    },
    async settingsSet(next, expected) {
      await wait(60);
      if (expected !== revision)
        throw {
          code: "LZ-VOICE-REVISION",
          message: "Voice settings changed elsewhere.",
        };
      settings = structuredClone(next);
      revision += 1;
      return snapshot();
    },
    async keySet(key) {
      await wait(60);
      if (!key) throw { code: "LZ-VOICE-SETTINGS", message: "Empty key." };
      keySet = true;
      return snapshot();
    },
    async keyClear() {
      keySet = false;
      return snapshot();
    },
    async whisperInstall(model, onProgress) {
      const total = WHISPER_BYTES[model];
      for (let step = 1; step <= 10; step += 1) {
        await wait(180);
        onProgress({ stage: "model", received: (total / 10) * step, total });
      }
      onProgress({ stage: "verify", received: total, total });
      await wait(300);
      binary = true;
      installed.add(model);
      onProgress({ stage: "done", received: total, total });
      return snapshot();
    },
    async whisperRemove(model) {
      if (model) installed.delete(model);
      else {
        installed.clear();
        binary = false;
      }
      return snapshot();
    },
    async transcribe(_wav, _purpose) {
      await wait(700);
      return {
        text: "Check why the retry test is flaky.",
        raw: "um check why the retry test is is flaky",
        cleaning: settings.cleaning,
        engine: settings.stt.engine,
        external: false,
        audioMs: 2400,
        elapsedMs: 700,
      };
    },
    async speak() {
      throw {
        code: "LZ-VOICE-ENDPOINT",
        message: "The dev bridge has no speech endpoint.",
      };
    },
    async copyText() {},
    async openMicrophoneSettings() {},
    async insertText() {
      throw {
        code: "LZ-VOICE-INSERT-REFUSED",
        message: "The foreground window belongs to Lazoo.",
      };
    },
    async overlay() {
      return undefined;
    },
    async onPtt() {
      return () => undefined;
    },
    async onOverlay(handler) {
      overlayListeners.add(handler);
      return () => {
        overlayListeners.delete(handler);
      };
    },
  };
}

const ACCOUNT_WORK = "acc00000-0000-4000-8000-000000000001";
const ACCOUNT_SIDE = "acc00000-0000-4000-8000-000000000002";
const ACCOUNT_KEY = "acc00000-0000-4000-8000-000000000003";

function mockWindow(
  accountId: string | null,
  kind: string,
  usedPercent: number,
  windowMinutes: number,
  resetInMinutes: number,
): UsageWindow {
  return {
    provider: "codex",
    accountId,
    kind,
    usedPercent,
    remaining: null,
    limit: null,
    windowMinutes,
    resetsAt: new Date(Date.now() + resetInMinutes * 60_000).toISOString(),
    observedAt: new Date().toISOString(),
    source: "codex app-server",
    planType: "pro",
  };
}

function mockAccount(
  id: string,
  label: string,
  credentialKind: "native-profile" | "api-key",
  extra: Partial<ProviderAccountRecord> = {},
): ProviderAccountRecord {
  return {
    spec: {
      id,
      provider: "codex",
      label,
      credentialKind,
      profileDirectory: "",
      credentialEnvironment:
        credentialKind === "api-key" ? "OPENAI_API_KEY" : null,
      baseUrl: null,
      apiProtocol: credentialKind === "api-key" ? "responses" : null,
      backendProvider: null,
      models: [],
      enabled: true,
    },
    revision: 2,
    hasSecret: credentialKind === "api-key",
    deleted: false,
    selections: 14,
    requests: 0,
    failures: 0,
    cooldownUntil: 0,
    lastStatus: null,
    lastLatencyMillis: null,
    updatedAt: new Date().toISOString(),
    createdAt: "2026-11-01T10:00:00Z",
    reservePercent: null,
    exhaustedUntil: null,
    reserveEnforceable: true,
    reserveReason: null,
    windows: [],
    ...extra,
  };
}

/**
 * Accounts that change as the UI changes them, with the daemon's revision
 * rules, so adding, signing in, routing and removing can all be clicked through.
 */
function mockAccountBook() {
  const accounts = mockAccounts();
  const policies: ProviderAccountPolicy[] = [
    {
      provider: "codex",
      mode: "priority",
      accountId: null,
      revision: 4,
      order: [ACCOUNT_WORK, ACCOUNT_SIDE],
    },
  ];
  const secrets = new Map<string, string>();
  // When a sign-in terminal was opened; the mock "finishes" it a few seconds on.
  const loginAt = new Map<string, number>();
  const stale = (what: string) => ({
    code: "LZ-REVISION-CONFLICT",
    message: `The ${what} changed elsewhere. Reload and try again.`,
  });
  const find = (id: unknown) =>
    accounts.find((account) => account.spec.id === id);

  return {
    list: () => ({
      version: 1,
      accounts: structuredClone(accounts),
      policies: structuredClone(policies),
    }),
    put(params: Record<string, unknown>) {
      const spec = params.spec as ProviderAccountSpec;
      const secret = params.secret as string | undefined;
      const existing = find(spec.id);
      // A stale update is refused before it can change the stored secret.
      if (existing && params.expectedRevision !== existing.revision)
        throw stale("account");
      if (secret) secrets.set(spec.id, secret);
      if (!existing) {
        const record: ProviderAccountRecord = {
          ...mockAccount(spec.id, spec.label, spec.credentialKind, {
            revision: 1,
            hasSecret: Boolean(secret),
            selections: 0,
            requests: 0,
            failures: 0,
            createdAt: new Date().toISOString(),
            reserveEnforceable: false,
            reserveReason: "No usage window has been reported yet.",
          }),
          spec: { ...spec },
        };
        accounts.push(record);
        return structuredClone(record);
      }
      existing.spec = { ...spec };
      existing.revision += 1;
      existing.hasSecret = existing.hasSecret || Boolean(secret);
      return structuredClone(existing);
    },
    remove(params: Record<string, unknown>) {
      const account = find(params.id);
      if (!account || params.expectedRevision !== account.revision)
        throw stale("account");
      account.deleted = true;
      account.revision += 1;
      // As the daemon does: routing policies are left as they were, so one
      // pinned to this account stays pinned until the owner changes it.
      return structuredClone(account);
    },
    policy(params: Record<string, unknown>) {
      let policy = policies.find((entry) => entry.provider === params.provider);
      if (!policy) {
        policy = {
          provider: String(params.provider),
          mode: "inherited",
          accountId: null,
          revision: 0,
          order: [],
        };
        policies.push(policy);
      }
      if (params.revision !== policy.revision) throw stale("account policy");
      policy.mode = params.mode as ProviderAccountPolicy["mode"];
      policy.accountId = (params.accountId as string | null) ?? null;
      policy.order = (params.order as string[] | undefined) ?? [];
      policy.revision += 1;
      return structuredClone(policy);
    },
    preferences(params: Record<string, unknown>) {
      const account = find(params.id);
      if (!account || params.expectedRevision !== account.revision)
        throw stale("account");
      account.reservePercent = (params.reservePercent as number | null) ?? null;
      account.revision += 1;
      return structuredClone(account);
    },
    login(params: Record<string, unknown>) {
      const account = find(params.id);
      if (!account || params.expectedRevision !== account.revision)
        throw stale("account");
      loginAt.set(account.spec.id, Date.now());
      return terminalRecord();
    },
    describe(params: Record<string, unknown>): ProviderDescription {
      const provider = String(params.provider);
      const account = params.accountId ? find(params.accountId) : undefined;
      const description = mockDescription(provider);
      if (!account) return description;
      const key = account.spec.credentialKind === "api-key";
      const signedIn = key
        ? !(secrets.get(account.spec.id) ?? "").includes("bad")
        : [ACCOUNT_WORK, ACCOUNT_SIDE].includes(account.spec.id) ||
          Date.now() - (loginAt.get(account.spec.id) ?? Infinity) > 7000;
      // A harness that cannot report identity still rejects a bad API key; a
      // native login or an accepted key stays "unknown".
      const reports =
        description.identity.state !== "unknown" || (key && !signedIn);
      const labelled = (account.spec.label || "account")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ".");
      return {
        ...description,
        accountId: account.spec.id,
        identity: !reports
          ? description.identity
          : {
              state: signedIn
                ? "signed-in"
                : key
                  ? "action-needed"
                  : "signed-out",
              method: key ? "api-key" : "subscription",
              email: key || !signedIn ? null : `${labelled}@example.com`,
              organization: null,
              plan: key || !signedIn ? null : "Pro",
              detail:
                signedIn || !key
                  ? null
                  : "The provider rejected this key (401).",
            },
        models: signedIn || !reports ? description.models : [],
        windows: account.windows,
      };
    },
  };
}

const UNREPORTED = {
  opencode: "OpenCode does not report who is signed in.",
  "github-copilot": "GitHub Copilot does not report who is signed in.",
} as Record<string, string>;

function mockModel(
  id: string,
  name: string,
  extra: Partial<ProviderModel> = {},
): ProviderModel {
  return {
    id,
    name,
    description: null,
    group: null,
    efforts: [],
    defaultEffort: null,
    isDefault: false,
    older: false,
    ...extra,
  };
}

function mockModels(provider: string): ProviderModel[] {
  const all = ["low", "medium", "high", "xhigh"];
  switch (provider) {
    case "claude-code":
      return [
        mockModel("opus", "Opus 5.5", {
          efforts: [...all, "max"],
          defaultEffort: "high",
        }),
        mockModel("fable", "Fable 5.2", {
          efforts: all.slice(0, 3),
          defaultEffort: "medium",
        }),
        mockModel("sonnet", "Sonnet 5.5", {
          efforts: all,
          defaultEffort: "medium",
          isDefault: true,
        }),
        mockModel("haiku", "Haiku 5.5"),
        mockModel("claude-opus-4-1", "Opus 4.1", { older: true }),
        mockModel("claude-sonnet-4-5", "Sonnet 4.5", { older: true }),
      ];
    case "codex":
      return [
        mockModel("gpt-6.3-astra", "GPT-6.3 Astra", {
          efforts: all,
          defaultEffort: "medium",
          isDefault: true,
        }),
        mockModel("gpt-6.2-astra", "GPT-6.2 Astra", {
          efforts: all,
          defaultEffort: "medium",
        }),
        mockModel("gpt-6.2-sol", "GPT-6.2 Sol", {
          efforts: all.slice(0, 3),
          defaultEffort: "medium",
        }),
        mockModel("gpt-6.1-terra", "GPT-6.1 Terra", {
          efforts: all.slice(0, 3),
          defaultEffort: "medium",
          older: true,
        }),
      ];
    case "opencode":
      return [
        ["openai", "gpt-6.3-astra", "GPT-6.3 Astra"],
        ["openai", "gpt-6.2-sol", "GPT-6.2 Sol"],
        ["anthropic", "claude-opus-5-5", "Opus 5.5"],
        ["anthropic", "claude-sonnet-5-5", "Sonnet 5.5"],
        ["google", "gemini-4-hydrogen-pro", "Gemini 4 Hydrogen Pro"],
        ["openrouter", "deepseek-v4", "DeepSeek V4"],
      ].map(([group, id, name]) =>
        mockModel(`${group}/${id}`, name!, { group: group! }),
      );
    case "antigravity":
      return [
        mockModel("gemini-4-hydrogen-pro", "Gemini 4 Hydrogen Pro", {
          isDefault: true,
        }),
        mockModel("gemini-4-hydrogen-flash", "Gemini 4 Hydrogen Flash"),
        mockModel("gemini-4-hydrogen-lite", "Gemini 4 Hydrogen Lite", {
          older: true,
        }),
      ];
    default:
      return [];
  }
}

/** The login already on this computer, as `provider.describe` would report it. */
function mockDescription(provider: string): ProviderDescription {
  const unreported = UNREPORTED[provider];
  const plans: Record<string, string> = {
    "claude-code": "Max",
    codex: "Pro",
    antigravity: "Google AI Pro",
  };
  const models = mockModels(provider);
  return {
    version: 1,
    provider,
    accountId: null,
    observedAt: new Date().toISOString(),
    identity: unreported
      ? {
          state: "unknown",
          method: null,
          email: null,
          organization: null,
          plan: null,
          detail: unreported,
        }
      : {
          state: "signed-in",
          method: "subscription",
          email: "you@example.com",
          organization: null,
          plan: plans[provider] ?? null,
          detail: null,
        },
    models,
    modelsDetail: models.length
      ? null
      : "GitHub Copilot did not list its models.",
    windows:
      provider === "codex"
        ? [
            mockWindow(null, "primary", 12, 300, 200),
            mockWindow(null, "secondary", 31, 10080, 4 * 1440),
          ]
        : [],
  };
}

function mockAccounts(): ProviderAccountRecord[] {
  return [
    mockAccount(ACCOUNT_WORK, "Work", "native-profile", {
      reservePercent: 20,
      windows: [
        mockWindow(ACCOUNT_WORK, "primary", 64, 300, 132),
        mockWindow(ACCOUNT_WORK, "secondary", 21, 10080, 5 * 1440),
      ],
    }),
    mockAccount(ACCOUNT_SIDE, "Personal", "native-profile", {
      exhaustedUntil: new Date(Date.now() + 95 * 60_000).toISOString(),
      windows: [
        mockWindow(ACCOUNT_SIDE, "primary", 100, 300, 95),
        mockWindow(ACCOUNT_SIDE, "secondary", 58, 10080, 2 * 1440),
      ],
    }),
    mockAccount(ACCOUNT_KEY, "CI key", "api-key", {
      reserveEnforceable: false,
      reserveReason:
        "API keys report request and token limits per minute, not a quota window.",
      requests: 212,
      failures: 3,
      lastStatus: 200,
      lastLatencyMillis: 640,
    }),
  ];
}

function mockUsage(provider: string): AccountUsageResult {
  const day = 24 * 3600 * 1000;
  const today = Math.floor(Date.now() / day) * day;
  const buckets: AccountUsageBucket[] = [];
  if (provider === "codex") {
    const shape: [string | null, number[]][] = [
      [ACCOUNT_WORK, [6, 9, 4, 12, 8, 14, 7]],
      [ACCOUNT_SIDE, [2, 0, 5, 3, 9, 11, 0]],
      [ACCOUNT_KEY, [0, 4, 4, 2, 0, 6, 3]],
      [null, [1, 0, 0, 2, 0, 1, 0]],
    ];
    for (const [accountId, turns] of shape)
      turns.forEach((count, index) => {
        if (!count) return;
        buckets.push({
          start: new Date(today - (6 - index) * day).toISOString(),
          provider,
          accountId,
          sessions: Math.ceil(count / 4),
          turnsCompleted: count,
          turnsFailed: index === 4 && accountId === ACCOUNT_SIDE ? 1 : 0,
          requests: accountId === ACCOUNT_KEY ? count * 9 : 0,
          failures: 0,
          inputTokens: count * 41_000,
          outputTokens: count * 3_900,
          tokensReported: count,
        });
      });
  }
  return {
    buckets,
    windows:
      provider === "codex" ? [mockWindow(null, "primary", 12, 300, 200)] : [],
    observableProviders: {
      codex: { windows: true, tokens: true, reason: null },
      "claude-code": {
        windows: false,
        tokens: false,
        reason: "Claude Code does not expose subscription windows to its hooks",
      },
      "github-copilot": {
        windows: false,
        tokens: true,
        reason: "not reported by ACP",
      },
      opencode: { windows: false, tokens: false, reason: "not reported" },
      antigravity: { windows: false, tokens: false, reason: "not reported" },
    },
  };
}
