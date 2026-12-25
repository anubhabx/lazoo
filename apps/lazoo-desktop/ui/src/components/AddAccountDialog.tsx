import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";

import { useBridge, useStore, useTerminals } from "../lib/context";
import {
  ACCOUNT_PROVIDERS,
  isAccountRecord,
  planLabel,
  policyFor,
} from "../lib/accounts";
import type {
  ProviderAccountRecord,
  ProviderAccountSpec,
  ProviderAccountsSnapshot,
  ProviderDescription,
  TerminalRecord,
  Uuid,
} from "../lib/protocol";
import {
  describeProvider,
  forgetDescription,
} from "../lib/useProviderDescription";
import { providerLabel } from "../lib/util";
import { Button, Dialog, Field, Spinner } from "./primitives";

const POLL_MS = 3000;
/** One slow or failed check is not an answer; this many in a row is. */
const UNKNOWN_LIMIT = 3;
const uuid = () => crypto.randomUUID();

/** What each way of signing in means for each harness, in plain words. */
const WAYS: Record<string, { subscription: string; key: string }> = {
  "claude-code": {
    subscription:
      "Your Claude Pro or Max plan. Claude's own sign-in opens in this window.",
    key: "An Anthropic API key. You pay for what you use.",
  },
  codex: {
    subscription:
      "Your ChatGPT plan: Plus, Pro, Business or Enterprise. Codex's own sign-in opens in this window.",
    key: "An OpenAI API key. You pay for what you use.",
  },
  "github-copilot": {
    subscription:
      "Your GitHub Copilot plan. GitHub's own sign-in opens in this window.",
    key: "A GitHub token that has Copilot access.",
  },
  opencode: {
    subscription: "OpenCode's own sign-in, for the providers that offer one.",
    key: "An API key for OpenAI, Anthropic, Google or OpenRouter.",
  },
  antigravity: {
    subscription:
      "Your Google account. Antigravity's own sign-in opens in this window.",
    key: "",
  },
};

const BACKENDS = [
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
  { value: "google", label: "Google" },
  { value: "openrouter", label: "OpenRouter" },
];

function keyRoute(provider: string, backend: string) {
  if (provider === "codex")
    return { env: "OPENAI_API_KEY", protocol: "responses" as const };
  if (provider === "claude-code")
    return { env: "ANTHROPIC_API_KEY", protocol: "anthropic" as const };
  if (provider === "github-copilot")
    return { env: "COPILOT_GITHUB_TOKEN", protocol: null };
  if (backend === "anthropic")
    return { env: "ANTHROPIC_API_KEY", protocol: "anthropic" as const };
  if (backend === "openai")
    return { env: "OPENAI_API_KEY", protocol: "responses" as const };
  if (backend === "google")
    return { env: "GOOGLE_GENERATIVE_AI_API_KEY", protocol: null };
  if (backend === "openrouter")
    return { env: "OPENROUTER_API_KEY", protocol: null };
  return { env: "OPENAI_API_KEY", protocol: null };
}

type Check =
  | { phase: "waiting" }
  | { phase: "signed-in"; description: ProviderDescription }
  | { phase: "action-needed"; description: ProviderDescription }
  | { phase: "unknown"; description: ProviderDescription | null };

/**
 * Ask the harness who is signed in, every three seconds and never two asks at
 * once, until it says. A harness that repeatedly cannot say stops the asking.
 */
function useSignInCheck(
  provider: string,
  accountId: Uuid | null,
  active: boolean,
): Check {
  const bridge = useBridge();
  const [check, setCheck] = useState<Check>({ phase: "waiting" });
  useEffect(() => {
    if (!active || !accountId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let unknowns = 0;
    setCheck({ phase: "waiting" });
    const tick = async () => {
      const entry = await describeProvider(bridge, provider, accountId, true);
      if (stopped) return;
      const state = entry.error ? "unknown" : entry.data?.identity.state;
      unknowns = state === "unknown" ? unknowns + 1 : 0;
      if (state === "signed-in" && entry.data)
        setCheck({ phase: "signed-in", description: entry.data });
      else if (unknowns >= UNKNOWN_LIMIT)
        setCheck({ phase: "unknown", description: entry.data });
      else {
        // The harness wants something more from the owner: say what, let them
        // finish, and keep asking in case it clears on its own.
        if (state === "action-needed" && entry.data)
          setCheck({ phase: "action-needed", description: entry.data });
        timer = setTimeout(() => void tick(), POLL_MS);
      }
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [bridge, provider, accountId, active]);
  return check;
}

function TerminalHost({ terminal }: { terminal: TerminalRecord }) {
  const terminals = useTerminals();
  const host = useRef<HTMLDivElement>(null);
  const key = `provider-login:${terminal.id}`;
  useSyncExternalStore(
    terminals.subscribe,
    terminals.getVersion,
    terminals.getVersion,
  );
  useLayoutEffect(() => {
    if (!host.current) return;
    terminals.mount(key, host.current);
    void terminals.adoptRecord(key, terminal);
    return () => {
      void terminals.release(key);
    };
  }, [key, terminal, terminals]);
  return (
    <div
      ref={host}
      className="terminal-host login-terminal"
      data-visible="true"
      aria-label="Provider sign-in terminal"
    />
  );
}

function signedInAs(description: ProviderDescription): string {
  const { email, plan } = description.identity;
  return [email ? `Signed in as ${email}` : "Signed in", planLabel(plan)]
    .filter(Boolean)
    .join(", ");
}

/** The provider's own sign-in, and what Lazoo has learned about it so far. */
function SignInPanel({
  terminal,
  check,
}: {
  terminal: TerminalRecord;
  check: Check;
}) {
  return (
    <div className="signin">
      <h3 className="signin__title" tabIndex={-1} data-step-focus>
        Sign in from your browser
      </h3>
      <p className="meta">
        The provider&apos;s own sign-in runs below and opens your browser. Lazoo
        notices when you are done.
      </p>
      <TerminalHost terminal={terminal} />
      <p className="signin__status" role="status" aria-live="polite">
        {check.phase === "waiting" ? (
          <>
            <Spinner /> Waiting for you to finish signing in…
          </>
        ) : check.phase === "signed-in" ? (
          signedInAs(check.description)
        ) : check.phase === "action-needed" ? (
          (check.description.identity.detail ??
          "Finish signing in in the terminal, then press Done.")
        ) : (
          "Lazoo cannot check this harness's sign-in. Press Done when the terminal says you are signed in."
        )}
      </p>
    </div>
  );
}

/** Sign in again to an account that already exists. */
export function SignInDialog({
  account,
  terminal,
  onClose,
}: {
  account: ProviderAccountRecord;
  terminal: TerminalRecord;
  onClose: () => void;
}) {
  const check = useSignInCheck(account.spec.provider, account.spec.id, true);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Sign in to ${account.spec.label}`}
      width={640}
      footer={
        <>
          <span className="spacer" />
          <Button
            variant={check.phase === "waiting" ? "default" : "primary"}
            onClick={onClose}
          >
            {check.phase === "waiting" ? "Close" : "Done"}
          </Button>
        </>
      }
    >
      <SignInPanel terminal={terminal} check={check} />
    </Dialog>
  );
}

type Step = "choose" | "subscription" | "key" | "keyReady";

export function AddAccountDialog({
  open,
  provider,
  snapshot,
  onClose,
  reload,
}: {
  open: boolean;
  provider: string;
  snapshot: ProviderAccountsSnapshot | null;
  onClose: () => void;
  reload: () => void;
}) {
  const store = useStore();
  const bridge = useBridge();
  const body = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<Step>("choose");
  const [harness, setHarness] = useState(provider);
  // The account this dialog has made so far, and the id it was made under.
  const [draftId, setDraftId] = useState(uuid);
  const [account, setAccount] = useState<ProviderAccountRecord | null>(null);
  const [terminal, setTerminal] = useState<TerminalRecord | null>(null);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [name, setName] = useState("");
  const [useIt, setUseIt] = useState<boolean | null>(null);
  const [secret, setSecret] = useState("");
  const [backend, setBackend] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [models, setModels] = useState("");
  const [checking, setChecking] = useState(false);
  const [rejected, setRejected] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<ProviderDescription | null>(null);
  const [finishing, setFinishing] = useState(false);
  // The automatic rename to the signed-in email, so Done can wait for it.
  const naming = useRef<Promise<ProviderAccountRecord> | null>(null);

  const check = useSignInCheck(
    harness,
    account?.spec.id ?? null,
    step === "subscription" && terminal !== null,
  );
  const policy = policyFor(snapshot, harness);
  const others = (snapshot?.accounts ?? []).filter(
    (entry) =>
      !entry.deleted &&
      entry.spec.provider === harness &&
      entry.spec.id !== draftId,
  );
  const chooses = policy.mode === "inherited" || policy.mode === "pinned";
  const joins = policy.mode === "priority" || policy.mode === "balanced";
  const useItNow = useIt ?? others.length === 0;
  const ways = WAYS[harness] ?? WAYS.codex!;
  const label = providerLabel(harness);
  const busy = starting || checking || finishing;
  const settled =
    (step === "subscription" && check.phase !== "waiting") ||
    step === "keyReady";

  function reset() {
    setStep("choose");
    setHarness(provider);
    setDraftId(uuid());
    setAccount(null);
    setTerminal(null);
    setStarting(false);
    setStartFailed(false);
    setName("");
    setUseIt(null);
    setSecret("");
    setBackend("");
    setBaseUrl("");
    setModels("");
    setChecking(false);
    setRejected(null);
    setAccepted(null);
    setFinishing(false);
    naming.current = null;
  }
  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Each step puts focus on its own first thing.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() =>
      body.current?.querySelector<HTMLElement>("[data-step-focus]")?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, step, terminal]);

  // A lost reply may still have committed. Adopt the account by its durable id
  // so the next attempt replaces its key instead of creating a second copy.
  useEffect(() => {
    if (account) return;
    const found = snapshot?.accounts.find((entry) => entry.spec.id === draftId);
    if (found) setAccount(found);
  }, [account, draftId, snapshot]);

  const baseSpec = (): ProviderAccountSpec => ({
    id: draftId,
    provider: harness,
    label: "",
    credentialKind: "native-profile",
    profileDirectory: "",
    credentialEnvironment: null,
    baseUrl: null,
    apiProtocol: null,
    backendProvider: null,
    models: [],
    enabled: true,
  });

  async function put(
    spec: ProviderAccountSpec,
    revision: number,
    operation: string,
    withSecret?: string,
  ) {
    const result = await store.mutate(
      "provider.accounts.put",
      {
        spec,
        expectedRevision: revision,
        ...(withSecret ? { secret: withSecret } : {}),
      },
      revision === 0
        ? `account.put:${spec.id}`
        : `account.${operation}:${spec.id}:${revision}`,
    );
    return isAccountRecord(result) ? result : null;
  }

  async function startSignIn() {
    setStep("subscription");
    setStarting(true);
    setStartFailed(false);
    let record = account;
    if (!record) {
      record = await put(
        {
          ...baseSpec(),
          label: `${label} account ${others.length + 1}`,
        },
        0,
        "put",
      );
      if (!record) {
        setStarting(false);
        setStep("choose");
        reload();
        return;
      }
      setAccount(record);
    }
    const opened = (await store.mutate(
      "provider.accounts.login",
      { id: record.spec.id, expectedRevision: record.revision },
      `account.login:${record.spec.id}:${record.revision}`,
    )) as TerminalRecord | null;
    setStarting(false);
    if (opened) setTerminal(opened);
    else setStartFailed(true);
  }

  async function rename(record: ProviderAccountRecord, next: string) {
    const renamed = await put(
      { ...record.spec, label: next },
      record.revision,
      "rename",
    );
    if (renamed) setAccount(renamed);
    return renamed ?? record;
  }

  // The account is named after the email it turned out to be, unless the owner
  // already named it.
  const signedEmail =
    check.phase === "signed-in" ? check.description.identity.email : null;
  useEffect(() => {
    if (!account || !signedEmail || name.trim()) return;
    if (account.spec.label !== signedEmail)
      naming.current = rename(account, signedEmail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedEmail]);

  async function checkKey(event: FormEvent) {
    event.preventDefault();
    if (!secret || checking) return;
    setChecking(true);
    setRejected(null);
    const route = keyRoute(harness, backend);
    const saved = account
      ? await put(account.spec, account.revision, "rotate", secret)
      : await put(
          {
            ...baseSpec(),
            label: name.trim() || `${label} API key`,
            credentialKind: "api-key",
            credentialEnvironment: route.env,
            baseUrl:
              harness === "github-copilot" ? null : baseUrl.trim() || null,
            apiProtocol: route.protocol,
            backendProvider: harness === "opencode" ? backend : null,
            models: models
              .split(",")
              .map((model) => model.trim())
              .filter(Boolean),
          },
          0,
          "put",
          secret,
        );
    // A secret never leaves component state and is gone as soon as the call settles.
    setSecret("");
    if (!saved) {
      setChecking(false);
      reload();
      return;
    }
    setAccount(saved);
    // What was known about this login was for the key it had before.
    forgetDescription(bridge, harness, saved.spec.id);
    const entry = await describeProvider(bridge, harness, saved.spec.id, true);
    setChecking(false);
    // Only an answer for this key counts, never an old one beside an error.
    const state = entry.error ? undefined : entry.data?.identity.state;
    if (state === "signed-in" || state === "unknown") {
      setAccepted(entry.data);
      setStep("keyReady");
    } else {
      setRejected(
        entry.data?.identity.detail ??
          entry.error?.message ??
          "The provider did not accept this key.",
      );
    }
  }

  /** False when the account could not be removed and is still saved. */
  async function discard() {
    if (!account) return true;
    const removed = await store.mutate(
      "provider.accounts.remove",
      { id: account.spec.id, expectedRevision: account.revision },
      `account.remove:${account.spec.id}:${account.revision}`,
    );
    if (!removed) {
      reload();
      return false;
    }
    setAccount(null);
    setDraftId(uuid());
    reload();
    return true;
  }

  async function dismiss() {
    if (busy) return;
    if (!settled) {
      if (!(await discard())) return;
    } else reload();
    setTerminal(null);
    onClose();
  }

  async function back() {
    if (busy) return;
    if (!(await discard())) return;
    setStep("choose");
    setRejected(null);
  }

  async function finish() {
    if (!account) return;
    setFinishing(true);
    // An automatic rename still in flight settles first, so the name entered
    // here is saved against the record it produced.
    const pending = naming.current;
    naming.current = null;
    const current = (pending ? await pending : null) ?? account;
    const wanted = step === "subscription" ? name.trim() || signedEmail : null;
    const record =
      wanted && wanted !== current.spec.label
        ? await rename(current, wanted)
        : current;
    if (useItNow && chooses) {
      const pinned = await store.mutate(
        "provider.accounts.policy",
        {
          provider: harness,
          mode: "pinned",
          accountId: record.spec.id,
          order: policy.order ?? [],
          revision: policy.revision,
        },
        `account.policy:${harness}:${policy.revision}`,
      );
      if (!pinned) {
        // The routing did not change; stay so the owner can try again.
        setFinishing(false);
        reload();
        return;
      }
    }
    setTerminal(null);
    setFinishing(false);
    reload();
    onClose();
  }

  const choice = (kind: "subscription" | "key", title: string) => (
    <button
      type="button"
      className="choice"
      data-step-focus={kind === "subscription" ? "" : undefined}
      onClick={() => (kind === "key" ? setStep("key") : void startSignIn())}
    >
      <strong>{title}</strong>
      <span>{ways[kind]}</span>
    </button>
  );

  const useItControl = chooses ? (
    <label className="check-row">
      <input
        type="checkbox"
        checked={useItNow}
        onChange={(event) => setUseIt(event.target.checked)}
      />
      <span>Use it for new sessions</span>
    </label>
  ) : joins ? (
    <p className="meta">It joins the accounts new sessions rotate through.</p>
  ) : null;

  const keyLocked = account !== null;
  const footer =
    step === "choose" ? (
      <>
        <span className="spacer" />
        <Button variant="ghost" onClick={() => void dismiss()}>
          Cancel
        </Button>
        {!ways.key ? (
          <Button variant="primary" onClick={() => void startSignIn()}>
            Continue
          </Button>
        ) : null}
      </>
    ) : step === "subscription" ? (
      <>
        <span className="spacer" />
        {startFailed ? (
          <Button onClick={() => void startSignIn()}>Try again</Button>
        ) : null}
        <Button variant="ghost" disabled={busy} onClick={() => void dismiss()}>
          Cancel
        </Button>
        {check.phase !== "waiting" ? (
          <Button
            variant="primary"
            loading={finishing}
            onClick={() => void finish()}
          >
            Done
          </Button>
        ) : null}
      </>
    ) : step === "key" ? (
      <>
        <span className="spacer" />
        <Button variant="ghost" disabled={busy} onClick={() => void back()}>
          Back
        </Button>
        <Button
          type="submit"
          form="add-key"
          variant="primary"
          loading={checking}
          disabled={!secret || (harness === "opencode" && !backend)}
        >
          Check key
        </Button>
      </>
    ) : (
      <>
        <span className="spacer" />
        <Button
          variant="primary"
          loading={finishing}
          onClick={() => void finish()}
        >
          Done
        </Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onClose={() => void dismiss()}
      title="Add an account"
      width={640}
      footer={footer}
    >
      <div ref={body} className="stack">
        {step === "choose" ? (
          <>
            <Field label="Harness" htmlFor="add-harness">
              <select
                id="add-harness"
                className="select"
                value={harness}
                onChange={(event) => setHarness(event.target.value)}
              >
                {ACCOUNT_PROVIDERS.map((entry) => (
                  <option key={entry} value={entry}>
                    {providerLabel(entry)}
                  </option>
                ))}
              </select>
            </Field>
            {ways.key ? (
              <fieldset className="ext-fieldset">
                <legend>How do you want to use it?</legend>
                <div className="choices">
                  {choice("subscription", "Sign in with your subscription")}
                  {choice("key", "Use an API key")}
                </div>
              </fieldset>
            ) : (
              <p className="meta" data-step-focus tabIndex={-1}>
                {ways.subscription}
              </p>
            )}
          </>
        ) : null}

        {step === "subscription" ? (
          <>
            {starting ? (
              <p className="signin__status" role="status">
                <Spinner /> Starting sign-in…
              </p>
            ) : startFailed || !terminal ? (
              <p
                className="ext-error"
                role="alert"
                data-step-focus
                tabIndex={-1}
              >
                Sign-in could not start. Try again, or cancel to remove the
                account.
              </p>
            ) : (
              <SignInPanel terminal={terminal} check={check} />
            )}
            <Field
              label="Name (optional)"
              htmlFor="add-name"
              hint="Leave it empty to name the account after its email."
            >
              <input
                id="add-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            {check.phase !== "waiting" ? useItControl : null}
          </>
        ) : null}

        {step === "key" ? (
          <form
            id="add-key"
            className="stack"
            onSubmit={(event) => void checkKey(event)}
          >
            {harness === "opencode" ? (
              <Field
                label="Which backend is the key for?"
                htmlFor="add-backend"
              >
                <select
                  id="add-backend"
                  className="select"
                  required
                  disabled={keyLocked}
                  data-step-focus=""
                  value={backend}
                  onChange={(event) => setBackend(event.target.value)}
                >
                  <option value="">Choose a backend</option>
                  {BACKENDS.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field
              label="API key"
              htmlFor="add-secret"
              hint="Saved once and protected by Windows for this user. It cannot be shown again."
            >
              <input
                id="add-secret"
                type="password"
                autoComplete="new-password"
                className="input"
                data-step-focus={harness === "opencode" ? undefined : ""}
                disabled={harness === "opencode" && !backend}
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            </Field>
            {rejected ? (
              <p className="ext-error" role="alert">
                {rejected} Enter the key again to retry.
              </p>
            ) : null}
            <Field label="Name (optional)" htmlFor="add-key-name">
              <input
                id="add-key-name"
                className="input"
                placeholder={`${label} API key`}
                disabled={keyLocked}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <details className="advanced">
              <summary>Advanced</summary>
              <div className="form-grid">
                {harness !== "github-copilot" ? (
                  <Field label="Base URL" htmlFor="add-base">
                    <input
                      id="add-base"
                      className="input"
                      placeholder="Optional, for a gateway"
                      disabled={keyLocked}
                      value={baseUrl}
                      onChange={(event) => setBaseUrl(event.target.value)}
                    />
                  </Field>
                ) : null}
                <Field
                  label="Only these models"
                  htmlFor="add-models"
                  hint="Optional, comma separated."
                >
                  <input
                    id="add-models"
                    className="input"
                    disabled={keyLocked}
                    value={models}
                    onChange={(event) => setModels(event.target.value)}
                  />
                </Field>
              </div>
            </details>
          </form>
        ) : null}

        {step === "keyReady" && accepted ? (
          <>
            <div role="status" tabIndex={-1} data-step-focus className="signin">
              <h3 className="signin__title">
                {accepted.identity.state === "signed-in"
                  ? "Key accepted"
                  : "Key saved"}
              </h3>
              <p className="meta">
                {accepted.identity.state !== "signed-in"
                  ? "Lazoo cannot check keys for this harness, so it uses this one as it is."
                  : accepted.models.length
                    ? `${accepted.models.length} ${accepted.models.length === 1 ? "model is" : "models are"} available with this key.`
                    : (accepted.modelsDetail ??
                      "This harness does not list its models.")}
              </p>
            </div>
            {useItControl}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
