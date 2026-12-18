import { ArrowDown, ArrowUp, Ellipsis } from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { AddAccountDialog, SignInDialog } from "../components/AddAccountDialog";
import { ModelPicker } from "../components/ModelPicker";
import {
  Badge,
  Button,
  Dialog,
  Empty,
  Field,
  Menu,
  Page,
  PageHeader,
  Section,
  Segmented,
  Switch,
  TableSkeleton,
} from "../components/primitives";
import {
  ACCOUNT_PROVIDERS,
  orderedAccounts,
  planLabel,
  policyFor,
  windowLabel,
  windowPercent,
} from "../lib/accounts";
import { useAppState, useBridge, useStore } from "../lib/context";
import type {
  AccountUsageBucket,
  AccountUsageResult,
  ProviderAccountPolicy,
  ProviderAccountRecord,
  ProviderAccountsSnapshot,
  TerminalRecord,
  UsageWindow,
  Uuid,
} from "../lib/protocol";
import {
  describeProvider,
  forgetDescription,
  useProviderDescription,
} from "../lib/useProviderDescription";
import { Failure, useRead } from "../lib/useRead";
import { providerLabel, untilTime } from "../lib/util";

const POOL_PROVIDERS = new Set(["codex", "claude-code", "opencode"]);
const RESERVES = [null, 10, 20, 30, 50, 75];

type Mode = ProviderAccountPolicy["mode"];
type Description = ReturnType<typeof useProviderDescription>;
interface Status {
  word: string;
  detail?: string;
  tone: "healthy" | "blocked" | "failed" | "dormant";
}

function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** One plain status: what Lazoo knows about the account first, then what the harness says. */
function statusOf(
  description: Description,
  account: ProviderAccountRecord | null,
): Status {
  if (account) {
    if (!account.spec.enabled) return { word: "Disabled", tone: "dormant" };
    if (
      account.exhaustedUntil &&
      Date.parse(account.exhaustedUntil) > Date.now()
    )
      return {
        word: `Out of room until ${untilTime(account.exhaustedUntil)}`,
        tone: "failed",
      };
    if (account.cooldownUntil * 1000 > Date.now())
      return { word: "Cooling down", tone: "blocked" };
    if (account.spec.credentialKind === "api-key" && !account.hasSecret)
      return { word: "Key needed", tone: "blocked" };
  }
  const identity = description.data?.identity;
  if (!identity)
    return description.loading
      ? { word: "Checking…", tone: "dormant" }
      : {
          word: "Can't check right now",
          detail: description.error?.message,
          tone: "dormant",
        };
  switch (identity.state) {
    case "signed-in":
      return { word: "Signed in", tone: "healthy" };
    case "signed-out":
      return { word: "Not signed in", tone: "blocked" };
    case "action-needed":
      return {
        word: "Needs attention",
        detail: identity.detail ?? undefined,
        tone: "blocked",
      };
    default:
      return {
        word: "Can't tell",
        detail: identity.detail ?? "This harness does not report it.",
        tone: "dormant",
      };
  }
}

export function AccountsPage() {
  const store = useStore();
  const bridge = useBridge();
  const accounts = useRead<ProviderAccountsSnapshot>("provider.accounts.list");
  const snapshot = accounts.data;
  const visible = useMemo(
    () => (snapshot?.accounts ?? []).filter((account) => !account.deleted),
    [snapshot],
  );
  const counts = (provider: string) =>
    visible.filter((account) => account.spec.provider === provider).length;
  const [provider, setProvider] = useState<string | null>(null);
  const current =
    provider ??
    ACCOUNT_PROVIDERS.find((entry) => counts(entry) > 0) ??
    ACCOUNT_PROVIDERS[0]!;
  const [adding, setAdding] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [signIn, setSignIn] = useState<{
    account: ProviderAccountRecord;
    terminal: TerminalRecord;
  } | null>(null);

  const policy = policyFor(snapshot, current);
  const mode = policy.mode;
  const members = orderedAccounts(
    visible.filter((account) => account.spec.provider === current),
    policy,
  );
  const enabled = members.filter((account) => account.spec.enabled);
  // The one account a test goes through, when only one can be chosen.
  const pinnedAccount =
    mode === "pinned"
      ? enabled.find((account) => account.spec.id === policy.accountId)
      : undefined;
  const label = providerLabel(current);
  // A radio only where it tells the truth: one login stays in use. In a
  // rotation or a pool nobody is "the" account, so rows say their part instead.
  const radios = mode === "inherited" || mode === "pinned";
  const rotation = mode === "priority" || mode === "balanced";
  const taking = list(enabled.map((account) => account.spec.label));

  async function setPolicy(
    next: Mode,
    accountId: Uuid | null,
    order: Uuid[] = policy.order ?? [],
  ) {
    const result = await store.mutate(
      "provider.accounts.policy",
      {
        provider: current,
        mode: next,
        accountId: next === "pinned" ? accountId : null,
        order,
        revision: policy.revision,
      },
      `account.policy:${current}:${policy.revision}`,
    );
    if (result) accounts.reload();
  }

  function runsOut(value: "stay" | "priority" | "balanced") {
    // The account in use now stays first in line.
    const inUse = policy.mode === "pinned" ? policy.accountId : null;
    const order = members
      .map((account) => account.spec.id)
      .sort((a, b) => Number(b === inUse) - Number(a === inUse));
    if (value === "stay")
      void setPolicy("pinned", enabled[0]?.spec.id ?? null, order);
    else void setPolicy(value, null, order);
  }

  function move(account: ProviderAccountRecord, offset: number) {
    const ids = members.map((member) => member.spec.id);
    const from = ids.indexOf(account.spec.id);
    const to = from + offset;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    void setPolicy(mode, policy.accountId, ids);
  }

  function refreshAll() {
    void describeProvider(bridge, current, null, true);
    for (const account of members)
      void describeProvider(bridge, current, account.spec.id, true);
  }

  const leadOf = (account: ProviderAccountRecord): ReactNode => {
    const name = account.spec.label;
    if (!account.spec.enabled) return <span className="account__tag">Off</span>;
    if (radios)
      return (
        <input
          type="radio"
          name={`use-${current}`}
          aria-label={`Use ${name} for new sessions`}
          checked={mode === "pinned" && policy.accountId === account.spec.id}
          onChange={() => void setPolicy("pinned", account.spec.id)}
        />
      );
    if (mode === "priority") {
      const place = enabled.indexOf(account) + 1;
      const index = members.indexOf(account);
      return (
        <>
          <span className="account__rank" title={`Number ${place} in line`}>
            {place}
          </span>
          <Button
            variant="ghost"
            icon
            aria-label={`Move ${name} up`}
            disabled={index === 0}
            onClick={() => move(account, -1)}
          >
            <ArrowUp size={12} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            icon
            aria-label={`Move ${name} down`}
            disabled={index === members.length - 1}
            onClick={() => move(account, 1)}
          >
            <ArrowDown size={12} aria-hidden="true" />
          </Button>
        </>
      );
    }
    if (mode === "api-pool")
      return (
        <span className="account__tag">
          {account.spec.credentialKind === "api-key" ? "Pooled" : "Not pooled"}
        </span>
      );
    return <span className="account__tag">Shared</span>;
  };

  const explain =
    mode === "priority"
      ? `New sessions use the first account in the list that has room, then the next. ${taking} ${enabled.length === 1 ? "takes" : "take"} part; this computer's login does not.`
      : mode === "balanced"
        ? `New sessions go to whichever account has been used least. ${taking} ${enabled.length === 1 ? "takes" : "take"} part; this computer's login does not.`
        : "New sessions stay on the account chosen above, even if it hits a limit.";

  return (
    <Page wide>
      <PageHeader
        title="Accounts"
        description="Which login new agent sessions start with. Sessions that are already running keep theirs."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add account
          </Button>
        }
        meta={
          <div className="harness-tabs" role="tablist" aria-label="Harness">
            {ACCOUNT_PROVIDERS.map((entry) => (
              <button
                key={entry}
                type="button"
                role="tab"
                className="harness-tab"
                aria-selected={entry === current}
                onClick={() => setProvider(entry)}
              >
                <span
                  className="harness-tab__swatch"
                  style={{ background: `var(--lz-provider-${entry})` }}
                  aria-hidden="true"
                />
                {providerLabel(entry)}
                {counts(entry) ? (
                  <span className="harness-tab__count">{counts(entry)}</span>
                ) : null}
              </button>
            ))}
          </div>
        }
      />
      <Failure error={accounts.error} />

      <Section label="Accounts list">
        {mode === "api-pool" ? (
          <p className="meta">
            New sessions share your API keys through Lazoo&apos;s local proxy.
            Turn off Pool API keys under Advanced to choose an account.
          </p>
        ) : null}
        <div
          className="accounts"
          role={radios ? "radiogroup" : "list"}
          aria-label={`${label} accounts`}
        >
          <ComputerRow
            provider={current}
            listed={!radios}
            lead={
              radios ? (
                <input
                  type="radio"
                  name={`use-${current}`}
                  aria-label={`Use this computer's ${label} login for new sessions`}
                  checked={mode === "inherited"}
                  onChange={() => void setPolicy("inherited", null)}
                />
              ) : (
                <span className="account__tag">Not used</span>
              )
            }
            action={
              radios ? null : (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Use this computer's ${label} login for new sessions`}
                  onClick={() => void setPolicy("inherited", null)}
                >
                  Use
                </Button>
              )
            }
          />
          {members.map((account) => (
            <AccountRow
              key={account.spec.id}
              account={account}
              listed={!radios}
              lead={leadOf(account)}
              onSignIn={(terminal) => setSignIn({ account, terminal })}
              reload={accounts.reload}
            />
          ))}
        </div>
        {!snapshot && !accounts.error ? <TableSkeleton rows={2} /> : null}
        {snapshot && !members.length ? (
          <p className="meta">
            Add another account and Lazoo can switch to it when this one runs
            out.
          </p>
        ) : null}

        {enabled.length >= 2 && mode !== "api-pool" ? (
          <div className="runs-out">
            <Field label="When it runs out" htmlFor="runs-out">
              <select
                id="runs-out"
                className="select"
                value={rotation ? mode : "stay"}
                onChange={(event) =>
                  runsOut(
                    event.target.value as "stay" | "priority" | "balanced",
                  )
                }
              >
                <option value="stay">Stay on this account</option>
                <option value="priority">Switch to the next account</option>
                <option value="balanced">Spread work across accounts</option>
              </select>
            </Field>
            <p className="meta">{explain}</p>
          </div>
        ) : null}
      </Section>

      <details className="advanced">
        <summary>Advanced</summary>
        <div className="advanced__body">
          {POOL_PROVIDERS.has(current) ? (
            <div className="advanced__row">
              <div>
                <strong>Pool API keys</strong>
                <p className="meta">
                  Share requests across your API keys through a local proxy on
                  this computer. Subscription sign-ins are not pooled.
                </p>
              </div>
              <Switch
                label="Pool API keys"
                checked={mode === "api-pool"}
                disabled={
                  mode !== "api-pool" &&
                  !enabled.some(
                    (account) => account.spec.credentialKind === "api-key",
                  )
                }
                onChange={(on) =>
                  void setPolicy(on ? "api-pool" : "inherited", null)
                }
              />
            </div>
          ) : null}
          <div className="advanced__block">
            <strong>Keep some for yourself</strong>
            <p className="meta">
              New sessions skip an account once it is within this share of its
              limit. It works only where the harness reports usage.
            </p>
            {members.length ? (
              members.map((account) => (
                <ReserveRow
                  key={account.spec.id}
                  account={account}
                  reload={accounts.reload}
                />
              ))
            ) : (
              <p className="meta">Add an account to set a reserve.</p>
            )}
          </div>
          <div className="advanced__row">
            <div>
              <strong>Test the connection</strong>
              <p className="meta">
                Sends one short prompt the way a new session would go. It uses a
                little of your quota.
              </p>
            </div>
            <Button onClick={() => setVerifying(true)}>
              Test the connection
            </Button>
          </div>
          <div className="advanced__row">
            <div>
              <strong>Refresh account info</strong>
              <p className="meta">
                Ask each login again who it is and what it can use.
              </p>
            </div>
            <Button onClick={refreshAll}>Refresh account info</Button>
          </div>
        </div>
      </details>

      <UsageSection provider={current} accounts={members} />

      {signIn ? (
        <SignInDialog
          account={signIn.account}
          terminal={signIn.terminal}
          onClose={() => {
            setSignIn(null);
            accounts.reload();
          }}
        />
      ) : null}
      <AddAccountDialog
        open={adding}
        provider={current}
        snapshot={snapshot}
        onClose={() => setAdding(false)}
        reload={accounts.reload}
      />
      <VerifyDialog
        open={verifying}
        provider={current}
        accountId={pinnedAccount?.spec.id ?? null}
        listsComputerLogin={mode !== "inherited" && !pinnedAccount}
        onClose={() => setVerifying(false)}
        reload={accounts.reload}
      />
    </Page>
  );
}

function WindowMeter({
  window,
  reserve = null,
}: {
  window: UsageWindow;
  reserve?: number | null;
}) {
  const percent = windowPercent(window);
  const level =
    percent === null
      ? "low"
      : percent >= 95
        ? "full"
        : percent >= 75
          ? "high"
          : "low";
  return (
    <span
      className="window"
      title={`${windowLabel(window)} window · ${window.source}${
        window.resetsAt ? ` · resets ${untilTime(window.resetsAt)}` : ""
      }`}
    >
      <span className="window__label">{windowLabel(window)}</span>
      <span className="meter" aria-hidden="true">
        <span
          className="meter__fill"
          data-level={level}
          style={{ width: `${Math.min(100, percent ?? 0)}%` }}
        />
        {reserve ? (
          <span className="meter__reserve" style={{ width: `${reserve}%` }} />
        ) : null}
      </span>
      <span className="window__value">
        {percent === null ? "—" : `${Math.round(percent)}%`}
      </span>
    </span>
  );
}

/** One row: who, plan, status, usage, and a lead cell that says how it is used. */
function Line({
  lead,
  name,
  plan,
  sub,
  status,
  windows,
  reserve,
  actions,
  listed,
  dimmed,
  checking,
  children,
}: {
  lead: ReactNode;
  name: string;
  plan: string | null;
  sub: string;
  status: Status;
  windows: UsageWindow[];
  reserve?: number | null;
  actions: ReactNode;
  listed: boolean;
  dimmed?: boolean;
  checking?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="account"
      role={listed ? "listitem" : undefined}
      data-enabled={!dimmed}
      aria-busy={checking || undefined}
    >
      <span className="account__lead">{lead}</span>
      <span className="account__who">
        <span className="account__label" title={name}>
          {name}
          {plan ? <Badge>{plan}</Badge> : null}
        </span>
        <span className="account__kind">{sub}</span>
      </span>
      <span className="account__state" data-tone={status.tone}>
        {status.word}
      </span>
      <span className="account__windows">
        {windows.slice(0, 2).map((window) => (
          <WindowMeter
            key={`${window.kind}:${window.source}`}
            window={window}
            reserve={reserve}
          />
        ))}
      </span>
      <span className="account__actions">{actions}</span>
      {status.detail ? (
        <span className="account__detail">{status.detail}</span>
      ) : null}
      {children}
    </div>
  );
}

/** The login already on this computer: always first, never added or removed here. */
function ComputerRow({
  provider,
  listed,
  lead,
  action,
}: {
  provider: string;
  listed: boolean;
  lead: ReactNode;
  action: ReactNode;
}) {
  const description = useProviderDescription(provider);
  const identity = description.data?.identity;
  return (
    <Line
      lead={lead}
      listed={listed}
      name={identity?.email ?? "This computer's login"}
      plan={planLabel(identity?.plan)}
      sub={`The ${providerLabel(provider)} login already on this computer`}
      status={statusOf(description, null)}
      windows={description.data?.windows ?? []}
      checking={description.loading}
      actions={action}
    />
  );
}

function AccountRow({
  account,
  listed,
  lead,
  onSignIn,
  reload,
}: {
  account: ProviderAccountRecord;
  listed: boolean;
  lead: ReactNode;
  onSignIn: (terminal: TerminalRecord) => void;
  reload: () => void;
}) {
  const store = useStore();
  const bridge = useBridge();
  useAppState();
  const description = useProviderDescription(
    account.spec.provider,
    account.spec.id,
  );
  const [form, setForm] = useState<"rename" | "key" | null>(null);
  const [text, setText] = useState("");
  const [removing, setRemoving] = useState(false);
  // Which opening of the form this is, so an earlier save cannot close a later one.
  const opened = useRef(0);
  const identity = description.data?.identity;
  const label = account.spec.label;
  const native = account.spec.credentialKind === "native-profile";
  const name = identity?.email ?? label;
  const kind = native
    ? "Subscription"
    : `API key${account.spec.backendProvider ? ` for ${account.spec.backendProvider}` : ""}`;
  const sub = [
    identity?.email && label !== identity.email ? label : null,
    kind,
    account.spec.models.length
      ? `only ${account.spec.models.join(", ")}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const needsSignIn =
    native &&
    account.spec.enabled &&
    (identity?.state === "signed-out" || identity?.state === "action-needed");

  async function mutate(
    method: string,
    params: Record<string, unknown>,
    key: string,
  ) {
    const result = await store.mutate(method, params, key);
    if (result) reload();
    return result;
  }
  async function signIn() {
    const terminal = (await store.mutate(
      "provider.accounts.login",
      { id: account.spec.id, expectedRevision: account.revision },
      `account.login:${account.spec.id}:${account.revision}`,
    )) as TerminalRecord | null;
    if (terminal) onSignIn(terminal);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    const renaming = form === "rename";
    const instance = opened.current;
    const result = await mutate(
      "provider.accounts.put",
      {
        spec: renaming ? { ...account.spec, label: text.trim() } : account.spec,
        expectedRevision: account.revision,
        ...(renaming ? {} : { secret: text }),
      },
      `account.${renaming ? "rename" : "rotate"}:${account.spec.id}:${account.revision}`,
    );
    // The old description belonged to the old key: drop it and ask again.
    if (result && !renaming) {
      forgetDescription(bridge, account.spec.provider, account.spec.id);
      void describeProvider(
        bridge,
        account.spec.provider,
        account.spec.id,
        true,
      );
    }
    // A form opened meanwhile has its own text; leave it alone. A new key is
    // not kept past the call that carried it.
    if (opened.current !== instance) return;
    setText("");
    if (result) setForm(null);
  }

  return (
    <Line
      lead={lead}
      listed={listed}
      name={name}
      plan={planLabel(identity?.plan)}
      sub={sub}
      status={statusOf(description, account)}
      windows={
        description.data?.windows.length
          ? description.data.windows
          : (account.windows ?? [])
      }
      reserve={account.reservePercent}
      dimmed={!account.spec.enabled}
      checking={description.loading}
      actions={
        <>
          {needsSignIn ? (
            <Button variant="ghost" onClick={() => void signIn()}>
              Sign in again
            </Button>
          ) : null}
          <Menu
            label={`More for ${label}`}
            items={[
              ...(native && account.spec.enabled
                ? [{ label: "Sign in again", onSelect: () => void signIn() }]
                : []),
              {
                label: "Rename",
                onSelect: () => {
                  opened.current += 1;
                  setText(label);
                  setForm("rename");
                },
              },
              ...(!native
                ? [
                    {
                      label: "Replace key",
                      onSelect: () => {
                        opened.current += 1;
                        setText("");
                        setForm("key");
                      },
                    },
                  ]
                : []),
              {
                label: account.spec.enabled ? "Disable" : "Enable",
                onSelect: () =>
                  void mutate(
                    "provider.accounts.put",
                    {
                      spec: { ...account.spec, enabled: !account.spec.enabled },
                      expectedRevision: account.revision,
                    },
                    `account.toggle:${account.spec.id}:${account.revision}`,
                  ),
              },
              {
                label: "Remove",
                danger: true,
                onSelect: () => setRemoving(true),
              },
            ]}
          >
            <Ellipsis size={14} aria-hidden="true" />
          </Menu>
        </>
      }
    >
      {form ? (
        <form
          className="account__form"
          onSubmit={(event) => void submit(event)}
        >
          <input
            className="input input--sm"
            aria-label={
              form === "rename"
                ? `New name for ${label}`
                : `New key for ${label}`
            }
            type={form === "rename" ? "text" : "password"}
            autoComplete={form === "rename" ? "off" : "new-password"}
            data-autofocus
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" disabled={!text.trim()}>
            {form === "rename" ? "Save name" : "Save new key"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              opened.current += 1;
              setForm(null);
              setText("");
            }}
          >
            Cancel
          </Button>
        </form>
      ) : null}
      <Dialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Remove ${label}?`}
        description={
          native
            ? "New sessions will no longer use it and sessions already running on it cannot be resumed. Its sign-in files stay on this computer."
            : "New sessions will no longer use it, and its saved key is deleted. Sessions already running on it cannot be resumed."
        }
        width={440}
      >
        <div className="form-actions">
          <Button variant="ghost" onClick={() => setRemoving(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setRemoving(false);
              void mutate(
                "provider.accounts.remove",
                { id: account.spec.id, expectedRevision: account.revision },
                `account.remove:${account.spec.id}:${account.revision}`,
              );
            }}
          >
            Remove {label}
          </Button>
        </div>
      </Dialog>
    </Line>
  );
}

function ReserveRow({
  account,
  reload,
}: {
  account: ProviderAccountRecord;
  reload: () => void;
}) {
  const store = useStore();
  const label = account.spec.label;
  return (
    <div className="advanced__reserve">
      <span className="truncate">{label}</span>
      <select
        className="select select--sm"
        aria-label={`Reserve for ${label}`}
        title={
          account.reserveEnforceable
            ? "Keep this share of the account's window for yourself"
            : (account.reserveReason ??
              "This harness does not report usage windows, so a reserve cannot be enforced.")
        }
        disabled={!account.reserveEnforceable}
        value={account.reservePercent ?? ""}
        onChange={(event) =>
          void store
            .mutate(
              "provider.accounts.preferences",
              {
                id: account.spec.id,
                expectedRevision: account.revision,
                reservePercent: event.target.value
                  ? Number(event.target.value)
                  : null,
              },
              `account.reserve:${account.spec.id}:${account.revision}`,
            )
            .then((result) => result && reload())
        }
      >
        {RESERVES.map((value) => (
          <option key={value ?? "none"} value={value ?? ""}>
            {value === null ? "No reserve" : `Keep ${value}%`}
          </option>
        ))}
      </select>
    </div>
  );
}

type Bucket = "day" | "hour";

function UsageSection({
  provider,
  accounts,
}: {
  provider: string;
  accounts: ProviderAccountRecord[];
}) {
  const [bucket, setBucket] = useState<Bucket>("day");
  const usage = useRead<AccountUsageResult>(
    "provider.accounts.usage",
    bucket === "day"
      ? { provider, bucket }
      : {
          provider,
          bucket,
          from: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
        },
    [provider, bucket],
  );
  const observed = usage.data?.observableProviders?.[provider] ?? null;
  const rows = useMemo(() => {
    const byAccount = new Map<string, AccountUsageBucket[]>();
    for (const row of usage.data?.buckets ?? []) {
      if (row.provider !== provider) continue;
      const key = row.accountId ?? "personal";
      byAccount.set(key, [...(byAccount.get(key) ?? []), row]);
    }
    return [...byAccount.entries()].map(([key, buckets]) => ({
      key,
      label:
        key === "personal"
          ? "Personal login"
          : (accounts.find((account) => account.spec.id === key)?.spec.label ??
            "Removed account"),
      buckets: buckets.sort((a, b) => a.start.localeCompare(b.start)),
    }));
  }, [usage.data, provider, accounts]);
  const span = bucket === "day" ? 7 : 24;

  return (
    <Section
      label="Usage"
      title="Usage"
      description={bucket === "day" ? "Last 7 days" : "Last 24 hours"}
      actions={
        <Segmented
          name="usage-bucket"
          label="Usage range"
          value={bucket}
          options={[
            { value: "day", label: "7 days" },
            { value: "hour", label: "24 hours" },
          ]}
          onChange={setBucket}
        />
      }
    >
      <Failure error={usage.error} />
      {rows.length ? (
        <div className="table-wrap">
          <table className="table usage">
            <thead>
              <tr>
                <th>Account</th>
                <th>Activity</th>
                <th className="num">Sessions</th>
                <th className="num">Turns</th>
                <th className="num">Failed</th>
                <th className="num">Requests</th>
                <th className="num">Tokens in / out</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const sum = (pick: (bucket: AccountUsageBucket) => number) =>
                  row.buckets.reduce((total, entry) => total + pick(entry), 0);
                const reported = sum((entry) => entry.tokensReported);
                return (
                  <tr key={row.key}>
                    <td>{row.label}</td>
                    <td>
                      <Spark
                        buckets={row.buckets}
                        span={span}
                        bucket={bucket}
                      />
                    </td>
                    <td className="mono num">
                      {sum((entry) => entry.sessions)}
                    </td>
                    <td className="mono num">
                      {sum((entry) => entry.turnsCompleted)}
                    </td>
                    <td className="mono num">
                      {sum((entry) => entry.turnsFailed)}
                    </td>
                    <td className="mono num">
                      {sum((entry) => entry.requests)}
                    </td>
                    <td className="mono num">
                      {reported
                        ? `${compact(sum((entry) => entry.inputTokens ?? 0))} / ${compact(sum((entry) => entry.outputTokens ?? 0))}`
                        : "not reported"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : usage.data ? (
        <Empty
          compact
          title={`No ${providerLabel(provider)} sessions in this range`}
        />
      ) : usage.error ? null : (
        <TableSkeleton rows={3} />
      )}
      {observed ? (
        <p className="meta">
          {observed.windows
            ? `Limits come from ${providerLabel(provider)} itself.`
            : `${providerLabel(provider)} does not report its limits to Lazoo.`}
        </p>
      ) : null}
    </Section>
  );
}

/** Turns per bucket as dithered bars: shape over precision. */
function Spark({
  buckets,
  span,
  bucket,
}: {
  buckets: AccountUsageBucket[];
  span: number;
  bucket: Bucket;
}) {
  const size = bucket === "day" ? 24 * 3600 * 1000 : 3600 * 1000;
  const end = Math.floor(Date.now() / size) * size;
  const values = Array.from({ length: span }, (_, index) => {
    const start = end - (span - 1 - index) * size;
    return buckets
      .filter((entry) => {
        const at = Date.parse(entry.start);
        return at >= start && at < start + size;
      })
      .reduce(
        (total, entry) => total + entry.turnsCompleted + entry.turnsFailed,
        0,
      );
  });
  const max = Math.max(1, ...values);
  return (
    <span className="spark" aria-label={`${values.join(", ")} turns`}>
      {values.map((value, index) => (
        <span
          key={index}
          className="spark__bar"
          style={{
            height: `${Math.max(value ? 12 : 0, (value / max) * 100)}%`,
          }}
        />
      ))}
    </span>
  );
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function VerifyDialog({
  open,
  provider,
  accountId,
  listsComputerLogin,
  onClose,
  reload,
}: {
  open: boolean;
  provider: string;
  /** The account every new session uses, when there is just one. */
  accountId: Uuid | null;
  /** The test may go through accounts whose models the list does not show. */
  listsComputerLogin: boolean;
  onClose: () => void;
  reload: () => void;
}) {
  const store = useStore();
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  async function verify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = (await store.mutate(
      "provider.accounts.verify",
      { provider, model: model.trim() || null },
      `account.verify:${provider}`,
    )) as { modelAnswered: boolean; routeVerified: boolean } | null;
    setBusy(false);
    if (result) {
      store.toast({
        tone: result.routeVerified ? "info" : "error",
        title: result.routeVerified
          ? "Connection works"
          : "Connection not confirmed",
        detail: result.routeVerified
          ? "The route new sessions use returned a model response."
          : result.modelAnswered
            ? "The provider answered, but the route changed or the result could not be recorded. Refresh and test again."
            : "The provider did not return a completed answer. Check the sign-in and model access.",
      });
      onClose();
    }
    reload();
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Test the ${providerLabel(provider)} connection`}
      description="Sends one short prompt the way a new session would go. It uses a little of your quota. Run it after signing in or changing accounts."
      width={440}
    >
      <form className="stack" onSubmit={(event) => void verify(event)}>
        <Field
          label="Verification model"
          htmlFor="account-verification-model"
          hint={
            [
              provider === "opencode"
                ? "Required for API keys, as backend/model."
                : null,
              listsComputerLogin
                ? "The list shows the login on this computer. Other accounts may offer different models, so you can type a model ID."
                : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
        >
          <ModelPicker
            id="account-verification-model"
            provider={provider}
            accountId={accountId}
            value={model}
            onChange={setModel}
          />
        </Field>
        <div className="form-actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Send one prompt
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
