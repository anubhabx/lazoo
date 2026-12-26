import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";

import {
  Avatar,
  Badge,
  Button,
  Dialog,
  Field,
  Empty,
  Kbd,
  Page,
  PageHeader,
  ProjectGlyph,
  Section,
  Switch,
  TableSkeleton,
} from "../components/primitives";
import { useAppState, useBridge, useStore } from "../lib/context";
import type {
  AuthorityMode,
  EmployeeRecord,
  NativeTrustPolicy,
  ProviderListEntry,
} from "../lib/protocol";
import { asFailure } from "../lib/bridge";
import { Failure, useRead } from "../lib/useRead";
import { EffortPicker, ModelPicker } from "../components/ModelPicker";
import { LaunchFlags } from "../components/LaunchFlags";
import { AddProjectDialog } from "../components/Rail";
import { AccountsPage } from "./Accounts";
import { PluginsPage } from "./Plugins";
import { SkillsPage } from "./Skills";
import { VoicePage } from "./VoiceSettings";
import type { SettingsSection } from "../lib/store";
import {
  AUTHORITY_MODES,
  FULL_ACCESS_HELP,
  authorityLabel,
  formatBytes,
  formatDuration,
  providerLabel,
  words,
} from "../lib/util";

const GROUPS: {
  label: string;
  items: { id: SettingsSection; label: string }[];
}[] = [
  {
    label: "Workspace",
    items: [
      { id: "general", label: "General" },
      { id: "voice", label: "Voice" },
    ],
  },
  {
    label: "Team",
    items: [
      { id: "employees", label: "Employees" },
      { id: "accounts", label: "Accounts" },
      { id: "harnesses", label: "Harnesses" },
    ],
  },
  {
    label: "Extensions",
    items: [
      { id: "skills", label: "Skills" },
      { id: "plugins", label: "Plugins" },
    ],
  },
  {
    label: "System",
    items: [
      { id: "projects", label: "Projects" },
      { id: "memory", label: "Memory" },
      { id: "resources", label: "Resources" },
      { id: "daemon", label: "Daemon" },
    ],
  },
];

export function SettingsPage() {
  const store = useStore();
  const state = useAppState();
  const section: SettingsSection =
    state.route.kind === "settings" ? state.route.section : "general";
  return (
    <section className="settings" aria-label="Settings">
      <nav className="settings__nav" aria-label="Settings sections">
        {GROUPS.map((group) => (
          <div
            key={group.label}
            className="settings__nav-group"
            role="group"
            aria-labelledby={`settings-group-${group.label}`}
          >
            <span
              id={`settings-group-${group.label}`}
              className="settings__group-label"
            >
              {group.label}
            </span>
            {group.items.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="row"
                aria-current={section === entry.id ? "page" : undefined}
                onClick={() =>
                  store.navigate({ kind: "settings", section: entry.id })
                }
              >
                <span className="row__label">{entry.label}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="settings__content" key={section}>
        {section === "general" ? <General /> : null}
        {section === "accounts" ? <AccountsPage /> : null}
        {section === "skills" ? <SkillsPage /> : null}
        {section === "plugins" ? <PluginsPage /> : null}
        {section === "voice" ? <VoicePage /> : null}
        {section === "employees" ? <Employees /> : null}
        {section === "harnesses" ? <Harnesses /> : null}
        {section === "projects" ? <Projects /> : null}
        {section === "memory" ? <Memory /> : null}
        {section === "resources" ? <Resources /> : null}
        {section === "daemon" ? <Daemon /> : null}
      </div>
    </section>
  );
}

/** Flat facts from any object; arrays of objects become tables. */
function JsonFacts({
  value,
  label = "Details",
}: {
  value: unknown;
  label?: string;
}) {
  if (value === null || value === undefined)
    return <span className="meta">Nothing yet.</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="meta">Empty.</span>;
    if (
      value.every(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && !Array.isArray(item),
      )
    ) {
      // A nullable field such as failureMessage can first appear on a later row.
      const columns = [
        ...new Set(
          value.flatMap((row) =>
            Object.keys(row).filter((key) => typeof row[key] !== "object"),
          ),
        ),
      ];
      return (
        <div
          className="table-wrap table-wrap--responsive"
          role="region"
          aria-label={label}
          tabIndex={0}
        >
          <table className="table">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column}>{words(column)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {value.map((row: Record<string, unknown>, index) => (
                <tr key={index}>
                  {columns.map((column) => (
                    <td
                      key={column}
                      className="mono"
                      data-label={words(column)}
                    >
                      {String(row[column] ?? "—")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return <span className="mono">{value.map(String).join(", ")}</span>;
  }
  if (typeof value !== "object")
    return <span className="mono">{String(value)}</span>;
  const entries = Object.entries(value as Record<string, unknown>);
  return (
    <>
      <dl className="facts">
        {entries
          .filter(([, item]) => typeof item !== "object" || item === null)
          .map(([key, item]) => (
            <FactPair key={key} label={words(key)} value={item} />
          ))}
      </dl>
      {entries
        .filter(([, item]) => typeof item === "object" && item !== null)
        .map(([key, item]) => (
          <div key={key}>
            <p className="section-title">{words(key)}</p>
            <JsonFacts value={item} label={words(key)} />
          </div>
        ))}
    </>
  );
}

function FactPair({ label, value }: { label: string; value: unknown }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="mono">{value === null ? "—" : String(value)}</dd>
    </>
  );
}

const SHORTCUTS: [string, string[]][] = [
  ["New work", ["Ctrl", "N"]],
  ["Search and commands", ["Ctrl", "K"]],
  ["Activity and details", ["Ctrl", "I"]],
  ["Toggle the sidebar", ["Ctrl", "B"]],
  ["Back, forward", ["Alt", "← →"]],
];

function General() {
  return (
    <Page>
      <PageHeader
        title="General"
        description="Conversations open on each agent's own TUI. Lazoo's record of requests, replies and delegations is in Activity."
      />
      <Section title="Keyboard">
        <div className="card">
          <dl className="facts facts--keys">
            {SHORTCUTS.map(([label, keys]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>
                  <Kbd keys={keys} />
                </dd>
              </Fragment>
            ))}
          </dl>
        </div>
      </Section>
      <Section
        title="Motion"
        description={
          "Pointer navigation uses short transitions. Keyboard navigation is instant. Turning off animations in Windows keeps avatars still and removes nonessential motion."
        }
      />
    </Page>
  );
}

const EMPLOYEE_HARNESSES = [
  "codex",
  "claude-code",
  "github-copilot",
  "opencode",
  "antigravity",
];

interface EmployeeForm {
  name: string;
  provider: string;
  role: string;
  model: string;
  reasoningEffort: string;
  authorityMode: AuthorityMode;
  checkoutPolicy: "isolated" | "read-only";
}

const BLANK_EMPLOYEE: EmployeeForm = {
  name: "",
  provider: "codex",
  role: "",
  model: "",
  reasoningEffort: "",
  authorityMode: "ask",
  checkoutPolicy: "isolated",
};

function formFor(employee: EmployeeRecord | null): EmployeeForm {
  if (!employee) return BLANK_EMPLOYEE;
  return {
    name: employee.name,
    provider: employee.provider,
    role: employee.role,
    model: employee.model ?? "",
    reasoningEffort: employee.reasoningEffort ?? "",
    authorityMode: employee.authorityMode,
    checkoutPolicy: employee.checkoutPolicy as EmployeeForm["checkoutPolicy"],
  };
}

/** One form for a new employee and for editing one. */
function EmployeeDialog({
  open,
  employee,
  detected,
  onClose,
  onSaved,
}: {
  open: boolean;
  /** The employee being edited; null creates one. */
  employee: EmployeeRecord | null;
  detected: ProviderListEntry[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const store = useStore();
  const [form, setForm] = useState<EmployeeForm>(() => formFor(employee));
  // Each opening, closing or switch of employee starts a new generation, so a
  // save that finishes late cannot close a dialog that is no longer its own.
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    if (open) setForm(formFor(employee));
  }, [open, employee]);
  const editing = employee !== null;

  function patch(next: Partial<EmployeeForm>) {
    setForm((value) => ({ ...value, ...next }));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const name = form.name.trim();
    if (!name) return;
    const started = generation.current;
    const result = employee
      ? await store.mutate(
          "employee.update",
          {
            id: employee.id,
            expectedRevision: employee.configurationRevision,
            name,
            role: form.role.trim(),
            // Empty clears it, back to the harness default.
            model: form.model.trim(),
            reasoningEffort: form.reasoningEffort.trim(),
            authorityMode: form.authorityMode,
            checkoutPolicy: form.checkoutPolicy,
            // What the form does not show is sent back as it is.
            instructions: employee.instructions,
            nativeSettings: employee.nativeSettings,
            activationPolicy: employee.activationPolicy,
            idleTimeoutSeconds: employee.idleTimeoutSeconds,
            enabled: employee.enabled,
          },
          `employee.update:${employee.id}:${employee.configurationRevision}`,
        )
      : await store.mutate(
          "employee.create",
          {
            name,
            provider: form.provider,
            role: form.role.trim(),
            instructions: "",
            model: form.model.trim() || null,
            reasoningEffort: form.reasoningEffort.trim() || null,
            nativeSettings: {},
            authorityMode: form.authorityMode,
            checkoutPolicy: form.checkoutPolicy,
            activationPolicy: "manual",
            idleTimeoutSeconds: 0,
            enabled: true,
          },
          `employee.create:${name}:${form.provider}`,
        );
    if (!result) return;
    onSaved();
    if (generation.current === started) onClose();
    store.toast({
      tone: "info",
      title: editing ? "Employee updated" : "Employee created",
      detail: name,
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${employee.name}` : "New employee"}
      description={
        editing
          ? "Changes apply to the next session this employee starts."
          : "A named identity on one harness. Lazoo probes the harness once; it does not start a model."
      }
      width={560}
    >
      <form className="stack" onSubmit={(event) => void save(event)}>
        <div className="form-grid">
          <Field label="Name" htmlFor="emp-name">
            <input
              id="emp-name"
              className="input"
              data-autofocus
              required
              value={form.name}
              onChange={(event) => patch({ name: event.target.value })}
            />
          </Field>
          <Field
            label="Harness"
            htmlFor="emp-provider"
            hint={
              editing
                ? "To use another harness, create a new employee."
                : detected.length
                  ? undefined
                  : "No harness detected on this machine yet."
            }
          >
            <select
              id="emp-provider"
              className="select"
              value={form.provider}
              disabled={editing}
              onChange={(event) =>
                // The model and effort belong to the harness they were chosen on.
                patch({
                  provider: event.target.value,
                  model: "",
                  reasoningEffort: "",
                })
              }
            >
              {EMPLOYEE_HARNESSES.map((provider) => (
                <option key={provider} value={provider}>
                  {providerLabel(provider)}
                  {detected.some((entry) => entry.provider === provider)
                    ? ""
                    : " (not detected)"}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Role" htmlFor="emp-role">
            <input
              id="emp-role"
              className="input"
              placeholder="e.g. backend"
              value={form.role}
              onChange={(event) => patch({ role: event.target.value })}
            />
          </Field>
          <Field label="Model" htmlFor="emp-model">
            <ModelPicker
              id="emp-model"
              provider={form.provider}
              value={form.model}
              onChange={(model) => patch({ model })}
            />
          </Field>
          <Field label="Reasoning effort" htmlFor="emp-effort">
            <EffortPicker
              id="emp-effort"
              provider={form.provider}
              model={form.model}
              value={form.reasoningEffort}
              onChange={(reasoningEffort) => patch({ reasoningEffort })}
            />
          </Field>
          <Field
            label="Authority ceiling"
            htmlFor="emp-authority"
            hint={
              form.authorityMode === "full-access"
                ? FULL_ACCESS_HELP
                : undefined
            }
          >
            <select
              id="emp-authority"
              className="select"
              value={form.authorityMode}
              onChange={(event) =>
                patch({ authorityMode: event.target.value as AuthorityMode })
              }
            >
              {AUTHORITY_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {authorityLabel(mode)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Checkout policy" htmlFor="emp-checkout">
            <select
              id="emp-checkout"
              className="select"
              value={form.checkoutPolicy}
              onChange={(event) =>
                patch({
                  checkoutPolicy: event.target
                    .value as EmployeeForm["checkoutPolicy"],
                })
              }
            >
              <option value="isolated">Isolated worktree</option>
              <option value="read-only">Read-only</option>
            </select>
          </Field>
        </div>
        <div className="form-actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!form.name.trim()}>
            {editing ? "Save changes" : "Create employee"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Employees() {
  const store = useStore();
  useAppState();
  const employees = useRead<EmployeeRecord[]>("employee.list");
  const providers = useRead<ProviderListEntry[]>("provider.list");
  const [open, setOpen] = useState(false);
  // The employee being edited; null while creating.
  const [shown, setShown] = useState<EmployeeRecord | null>(null);

  function show(employee: EmployeeRecord | null) {
    setShown(employee);
    setOpen(true);
  }

  async function disable(employee: EmployeeRecord) {
    const ok = await store.mutate(
      "employee.disable",
      { id: employee.id, expectedRevision: employee.configurationRevision },
      `employee.disable:${employee.id}:${employee.configurationRevision}`,
    );
    if (ok) employees.reload();
  }

  const list = Array.isArray(employees.data) ? employees.data : [];
  const detected = (providers.data ?? []).filter((entry) => entry.detected);

  return (
    <Page>
      <PageHeader
        title="Employees"
        description="Named identities on a harness. Creating one runs a bounded readiness probe, never a model. Set up agents offers the recommended team for the harnesses on this machine."
        actions={
          <>
            <Button variant="ghost" onClick={() => store.openSetup()}>
              Set up agents
            </Button>
            <Button variant="primary" onClick={() => show(null)}>
              New employee
            </Button>
          </>
        }
      />
      <Failure error={employees.error} />
      {list.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Harness</th>
                <th>Role</th>
                <th>Model</th>
                <th>Authority</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((employee) => (
                <tr key={employee.id}>
                  <td>
                    <span className="cell-identity">
                      <Avatar
                        name={employee.name}
                        provider={employee.provider}
                        size={20}
                      />
                      {employee.name}
                      {employee.enabled ? null : <Badge>disabled</Badge>}
                    </span>
                  </td>
                  <td>{providerLabel(employee.provider)}</td>
                  <td>
                    {employee.role ? <Badge>{employee.role}</Badge> : "—"}
                  </td>
                  <td className="mono">
                    <span
                      className="cell-truncate"
                      title={employee.model ?? undefined}
                    >
                      {employee.model ?? "harness default"}
                      {employee.reasoningEffort
                        ? ` · ${employee.reasoningEffort}`
                        : ""}
                    </span>
                  </td>
                  <td>{authorityLabel(employee.authorityMode)}</td>
                  <td className="cell-actions">
                    <Button
                      variant="ghost"
                      aria-label={`Edit ${employee.name}`}
                      onClick={() => show(employee)}
                    >
                      Edit
                    </Button>
                    {employee.enabled ? (
                      <Button
                        variant="ghost"
                        onClick={() => void disable(employee)}
                      >
                        Disable
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : employees.data ? (
        <Empty
          title="No employees yet."
          detail="Add one with New employee, or let Set up agents create the recommended team."
        />
      ) : employees.error ? null : (
        <TableSkeleton rows={3} />
      )}
      <EmployeeDialog
        open={open}
        employee={shown}
        detected={detected}
        onClose={() => setOpen(false)}
        onSaved={employees.reload}
      />
    </Page>
  );
}

function Harnesses() {
  const providers = useRead<ProviderListEntry[]>("provider.list");
  const roster = useRead<unknown>("roster.get");
  return (
    <Page>
      <PageHeader
        title="Harnesses"
        description="What Lazoo detected on this machine, with the native trust policy and launch flags per harness."
      />
      <Failure error={providers.error} />
      <Section>
        {providers.data ? (
          <div
            className="table-wrap table-wrap--responsive"
            role="region"
            aria-label="Detected harnesses"
            tabIndex={0}
          >
            <table className="table">
              <thead>
                <tr>
                  <th>Harness</th>
                  <th>Detected</th>
                  <th>Executable</th>
                  <th>Source</th>
                  <th>Auto-accept managed trust</th>
                </tr>
              </thead>
              <tbody>
                {providers.data.map((entry) => (
                  <tr key={entry.provider}>
                    <td data-label="Harness">
                      {providerLabel(entry.provider)}
                    </td>
                    <td data-label="Detected">
                      {entry.detected ? (
                        <Badge tone="success">detected</Badge>
                      ) : (
                        <Badge>not found</Badge>
                      )}
                    </td>
                    <td className="mono" data-label="Executable">
                      {entry.executable ?? "—"}
                    </td>
                    <td data-label="Source">{entry.discoverySource ?? "—"}</td>
                    <td data-label="Auto-accept managed trust">
                      {entry.provider === "claude-code" ||
                      entry.provider === "antigravity" ? (
                        <TrustPolicy provider={entry.provider} />
                      ) : (
                        <span className="meta">not applicable</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : providers.error ? null : (
          <TableSkeleton rows={5} />
        )}
      </Section>
      {providers.data ? (
        <Section
          title="Launch flags"
          description="One argument per line: put a value on the line after its flag. Changes apply from the next start."
        >
          <div className="stack">
            {providers.data.map((entry) => (
              <LaunchFlags key={entry.provider} provider={entry.provider} />
            ))}
          </div>
        </Section>
      ) : null}
      <Section title="Roster">
        <div className="card">
          <Failure error={roster.error} />
          <JsonFacts value={roster.data} />
        </div>
      </Section>
    </Page>
  );
}

function TrustPolicy({ provider }: { provider: string }) {
  const bridge = useBridge();
  const store = useStore();
  const policy = useRead<NativeTrustPolicy>("native.trust.policy.show", {
    provider,
  });
  if (policy.error) return <span className="meta">{policy.error.code}</span>;
  if (!policy.data) return <span className="meta">…</span>;
  const current = policy.data;
  async function toggle() {
    try {
      if (current.autoAcceptManagedNextTime) {
        await bridge.call("native.trust.policy.reset", {
          provider,
          expectedRevision: current.revision,
        });
      } else {
        await bridge.call("native.trust.policy.set", {
          provider,
          expectedRevision: current.revision,
          autoAcceptManagedNextTime: true,
        });
      }
    } catch (error) {
      const failure = asFailure(error);
      store.toast({
        tone: "error",
        title: failure.code,
        detail: failure.message,
      });
    }
    policy.reload();
  }
  return (
    <Switch
      checked={current.autoAcceptManagedNextTime}
      label={`Auto-accept managed workspace trust for ${providerLabel(provider)}`}
      onChange={() => void toggle()}
    />
  );
}

function Projects() {
  const { projects } = useAppState();
  const [adding, setAdding] = useState(false);

  return (
    <Page>
      <PageHeader
        title="Projects"
        description="Registered local repositories. Each is a space with its own conversations."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            Register a project
          </Button>
        }
      />
      {projects.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Path</th>
                <th>Checkout</th>
                <th>Registered</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => (
                <tr key={project.id}>
                  <td>
                    <span className="cell-identity">
                      <ProjectGlyph name={project.displayName} size={18} />
                      {project.displayName}
                    </span>
                  </td>
                  <td className="mono">
                    <span
                      className="cell-truncate"
                      title={project.canonicalPath}
                    >
                      {project.canonicalPath}
                    </span>
                  </td>
                  <td>{words(project.checkoutMode)}</td>
                  <td>{new Date(project.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="No projects registered"
          detail="Home holds projectless conversations. Register a repository to give it its own space."
        />
      )}
      <AddProjectDialog open={adding} onClose={() => setAdding(false)} />
    </Page>
  );
}

function Memory() {
  const policy = useRead<unknown>("memory.policy.show");
  const queue = useRead<unknown>("memory.queue.status");
  const worker = useRead<unknown>("memory.worker.show");
  return (
    <Page>
      <PageHeader
        title="Memory"
        description="Retention policy, the archive queue, and the opt-in summary worker."
      />
      <Section title="Policy">
        <div className="card">
          <Failure error={policy.error} />
          <JsonFacts value={policy.data} />
        </div>
      </Section>
      <Section title="Queue">
        <div className="card">
          <Failure error={queue.error} />
          <JsonFacts value={queue.data} />
        </div>
      </Section>
      <Section title="Summary worker">
        <div className="card">
          <Failure error={worker.error} />
          <JsonFacts value={worker.data} />
        </div>
      </Section>
    </Page>
  );
}

function Resources() {
  const resources = useRead<Record<string, unknown>>("system.resources");
  const budget = useRead<unknown>("system.budget");
  const daemon = resources.data?.daemon as
    | {
        cpuMillis: number;
        workingSetBytes: number;
        peakWorkingSetBytes: number;
        handleCount: number;
        liveSessions: number;
        uptimeMillis: number;
      }
    | undefined;
  return (
    <Page>
      <PageHeader
        title="Resources"
        description="Point samples of what Lazoo itself uses. Provider trees are reported beside it, never counted against it."
      />
      <Section
        title="Daemon"
        actions={
          <Button variant="ghost" onClick={resources.reload}>
            Sample again
          </Button>
        }
      >
        <div className="card">
          <Failure error={resources.error} />
          {daemon ? (
            <dl className="facts">
              <FactPair
                label="Working set"
                value={formatBytes(daemon.workingSetBytes)}
              />
              <FactPair
                label="Peak"
                value={formatBytes(daemon.peakWorkingSetBytes)}
              />
              <FactPair
                label="CPU time"
                value={formatDuration(daemon.cpuMillis)}
              />
              <FactPair
                label="Uptime"
                value={formatDuration(daemon.uptimeMillis)}
              />
              <FactPair label="Handles" value={daemon.handleCount} />
              <FactPair label="Live sessions" value={daemon.liveSessions} />
            </dl>
          ) : (
            <JsonFacts value={resources.data} />
          )}
        </div>
      </Section>
      <Section title="Budget">
        <div className="card">
          <Failure error={budget.error} />
          <JsonFacts value={budget.data} />
        </div>
      </Section>
    </Page>
  );
}

function Daemon() {
  const { status, connectionError } = useAppState();
  return (
    <Page>
      <PageHeader
        title="Daemon"
        description="The local control plane this window is connected to."
      />
      <div className="card">
        <Failure error={connectionError} />
        {status ? (
          <dl className="facts">
            <FactPair label="Version" value={status.daemonVersion} />
            <FactPair label="Protocol" value={status.protocolVersion} />
            <FactPair label="Schema" value={status.schemaVersion} />
            <FactPair label="Journal" value={status.journalMode} />
            <FactPair label="Data root" value={status.dataRoot} />
            <FactPair label="Boot" value={status.bootId} />
            <FactPair
              label="Uptime"
              value={formatDuration(status.uptimeMillis)}
            />
            <FactPair label="Projects" value={status.projectCount} />
            <FactPair label="Event high-water" value={status.eventHighWater} />
            <FactPair label="Pending outbox" value={status.pendingOutbox} />
            <FactPair
              label="Emergency incidents"
              value={status.emergencyIncidentCount}
            />
            <FactPair
              label="Degraded"
              value={
                status.degraded.length ? status.degraded.join(", ") : "none"
              }
            />
          </dl>
        ) : (
          <span className="meta">Not connected.</span>
        )}
      </div>
    </Page>
  );
}
