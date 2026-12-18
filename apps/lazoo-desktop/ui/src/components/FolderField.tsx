import { useState } from "react";

import { asFailure } from "../lib/bridge";
import { useBridge } from "../lib/context";
import { Button, Field } from "./primitives";

/** A path you can pick in Explorer or type. */
export function FolderField({
  id,
  label,
  hint,
  title,
  placeholder,
  value,
  onChange,
  autoFocus,
  error,
}: {
  id: string;
  label: string;
  hint?: string;
  /** Title of the Windows folder picker. */
  title: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  /** Why this folder was refused. */
  error?: string | null;
}) {
  const bridge = useBridge();
  const [problem, setProblem] = useState<string | null>(null);

  async function browse() {
    setProblem(null);
    try {
      const chosen = await bridge.pickFolder(title, value.trim() || undefined);
      if (chosen) onChange(chosen);
    } catch (error) {
      setProblem(asFailure(error).message);
    }
  }

  return (
    <Field
      label={label}
      htmlFor={id}
      hint={error || problem ? undefined : hint}
    >
      <span className="folder-field">
        <input
          id={id}
          className="input mono-input"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          data-autofocus={autoFocus ? true : undefined}
          onChange={(event) => {
            // A picker failure belongs to the folder that was being picked.
            setProblem(null);
            onChange(event.target.value);
          }}
        />
        <Button onClick={() => void browse()}>Browse…</Button>
      </span>
      {error || problem ? (
        <span className="ext-error" role="alert">
          {error || problem}
        </span>
      ) : null}
    </Field>
  );
}
