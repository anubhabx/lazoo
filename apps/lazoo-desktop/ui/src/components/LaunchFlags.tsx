import { useState, type FormEvent } from "react";

import { asFailure } from "../lib/bridge";
import { useBridge, useStore } from "../lib/context";
import type { ProviderLaunchFlags, RpcFailure } from "../lib/protocol";
import { Failure, useRead } from "../lib/useRead";
import { providerLabel } from "../lib/util";
import { Button, Field } from "./primitives";

/** The arguments the user adds to one harness's command line, one per line. */
export function LaunchFlags({ provider }: { provider: string }) {
  const bridge = useBridge();
  const store = useStore();
  const flags = useRead<ProviderLaunchFlags>("provider.launch.show", {
    provider,
  });
  // Null until the user types, so the stored flags show as they are.
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState<RpcFailure | null>(null);
  const [saving, setSaving] = useState(false);
  const text = draft ?? flags.data?.args.join("\n") ?? "";
  const label = `${providerLabel(provider)} launch flags`;
  const id = `launch-flags-${provider}`;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!flags.data) return;
    setSaving(true);
    setRefused(null);
    try {
      await bridge.call("provider.launch.set", {
        provider,
        args: text
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
        expectedRevision: flags.data.revision,
      });
      store.toast({ tone: "info", title: `${label} saved` });
    } catch (error) {
      setRefused(asFailure(error));
    }
    setSaving(false);
    // Also after a refusal: a stale revision has to be read again.
    flags.reload();
  }

  return (
    <form
      className="stack"
      aria-label={label}
      onSubmit={(event) => void save(event)}
    >
      <Field label={label} htmlFor={id}>
        <textarea
          id={id}
          className="textarea mono"
          rows={3}
          spellCheck={false}
          value={text}
          disabled={!flags.data}
          onChange={(event) => setDraft(event.target.value)}
        />
      </Field>
      <Failure error={refused ?? flags.error} />
      <div>
        <Button
          type="submit"
          aria-label={`Save ${label}`}
          loading={saving}
          disabled={!flags.data}
        >
          Save
        </Button>
      </div>
    </form>
  );
}
