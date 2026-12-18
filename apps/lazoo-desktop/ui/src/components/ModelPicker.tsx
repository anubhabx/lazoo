import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { EFFORTS } from "../lib/presets";
import type { ProviderModel } from "../lib/protocol";
import { useProviderDescription } from "../lib/useProviderDescription";
import { Button } from "./primitives";

const OTHER = "@@other";

const modelLabel = (model: ProviderModel) =>
  model.name && model.name !== model.id
    ? `${model.name} · ${model.id}`
    : model.id;

/**
 * Pick a model from what this harness offers. Typing an ID stays possible at
 * every point: while the list loads, when it cannot be had, or by choice.
 */
export function ModelPicker({
  id,
  provider,
  accountId = null,
  value,
  onChange,
  size = "md",
}: {
  id: string;
  provider: string;
  accountId?: string | null;
  value: string;
  onChange: (value: string) => void;
  size?: "md" | "sm";
}) {
  const { data, error, loading } = useProviderDescription(provider, accountId);
  const [custom, setCustom] = useState(false);
  const focusNext = useRef(false);
  const field = useRef<HTMLSelectElement & HTMLInputElement>(null);
  useEffect(() => setCustom(false), [provider, accountId]);
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    field.current?.focus();
  }, [custom]);

  const models = data?.models ?? [];
  const known = models.some((model) => model.id === value);
  const typing = custom || (!loading && models.length === 0);
  // Read before the commit that swaps the select for the input: only then is
  // it known whether the select still held focus.
  const selectHadFocus = useRef(false);
  selectHadFocus.current =
    field.current?.tagName === "SELECT" &&
    document.activeElement === field.current;
  // A lookup that fails while the select is focused must not strand the keyboard.
  useLayoutEffect(() => {
    if (typing && selectHadFocus.current) field.current?.focus();
  }, [typing]);
  const suffix = size === "sm" ? "sm" : "";
  const defaultModel = models.find((model) => model.isDefault);
  const status = loading
    ? "Loading models…"
    : error && !data
      ? `Could not load the model list (${error.code}). Type a model ID instead.`
      : models.length === 0
        ? `${data?.modelsDetail ?? "This harness does not report its models."} Type a model ID, or leave it empty for the default.`
        : null;
  const statusId = `${id}-status`;

  function options() {
    const grouped = models.some((model) => model.group);
    if (grouped) {
      const groups = new Map<string, ProviderModel[]>();
      for (const model of models) {
        const key = model.group ?? "Other";
        groups.set(key, [...(groups.get(key) ?? []), model]);
      }
      return [...groups.entries()].map(([group, list]) => (
        <optgroup key={group} label={group}>
          {list.map((model) => (
            <option key={model.id} value={model.id}>
              {modelLabel(model)}
            </option>
          ))}
        </optgroup>
      ));
    }
    const older = models.filter((model) => model.older);
    return (
      <>
        {models
          .filter((model) => !model.older)
          .map((model) => (
            <option key={model.id} value={model.id}>
              {modelLabel(model)}
            </option>
          ))}
        {older.length ? (
          <optgroup label="Older models">
            {older.map((model) => (
              <option key={model.id} value={model.id}>
                {modelLabel(model)}
              </option>
            ))}
          </optgroup>
        ) : null}
      </>
    );
  }

  return (
    <div className="model-picker">
      {typing ? (
        <span className="model-picker__typed">
          <input
            id={id}
            ref={field}
            className={`input ${suffix ? `input--${suffix}` : ""} mono-input`}
            value={value}
            placeholder="Model ID, or empty for the default"
            aria-describedby={status ? statusId : undefined}
            onChange={(event) => onChange(event.target.value)}
          />
          {models.length ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                focusNext.current = true;
                setCustom(false);
              }}
            >
              Choose from the list
            </Button>
          ) : null}
        </span>
      ) : (
        <select
          id={id}
          ref={field}
          className={`select ${suffix ? `select--${suffix}` : ""}`}
          value={value}
          aria-describedby={status ? statusId : undefined}
          onChange={(event) => {
            if (event.target.value === OTHER) {
              focusNext.current = true;
              setCustom(true);
            } else onChange(event.target.value);
          }}
        >
          <option value="">
            {defaultModel
              ? `Harness default (${defaultModel.name})`
              : "Harness default"}
          </option>
          {value && !known ? (
            <option value={value}>
              {data ? `${value} (not offered by this login)` : value}
            </option>
          ) : null}
          {options()}
          <option value={OTHER}>Other model ID…</option>
        </select>
      )}
      <span id={statusId} className="field__hint" aria-live="polite">
        {status}
      </span>
    </div>
  );
}

/** The efforts a model takes: its own list, else the harness's usual ones. */
export function effortsFor(
  provider: string,
  models: ProviderModel[],
  model: string,
): string[] {
  const chosen = models.find((entry) =>
    model ? entry.id === model : entry.isDefault,
  );
  return chosen?.efforts.length ? chosen.efforts : (EFFORTS[provider] ?? []);
}

/** Effort levels for the chosen model; the harness default when it has none. */
export function EffortPicker({
  id,
  provider,
  model,
  value,
  onChange,
  size = "md",
}: {
  id: string;
  provider: string;
  model: string;
  value: string;
  onChange: (value: string) => void;
  size?: "md" | "sm";
}) {
  const { data, error } = useProviderDescription(provider);
  const chosen = data?.models.find((entry) =>
    model ? entry.id === model : entry.isDefault,
  );
  const options = effortsFor(provider, data?.models ?? [], model);
  const latest = useRef(onChange);
  latest.current = onChange;
  const subject = `${provider}|${model}`;
  const settledFor = useRef(subject);
  // Choosing a model that cannot take the effort drops it to the default. A saved effort is
  // never dropped on opening a form, or because the list could not be read.
  useEffect(() => {
    if (settledFor.current === subject || (!data && !error)) return;
    settledFor.current = subject;
    if (data && value && !options.includes(value)) latest.current("");
  }, [subject, data, error, value, options]);

  return (
    <select
      id={id}
      className={`select ${size === "sm" ? "select--sm" : ""}`}
      value={value}
      disabled={!options.length && !value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">Harness default</option>
      {value && !options.includes(value) ? (
        <option value={value}>{`${value} (not offered for this model)`}</option>
      ) : null}
      {options.map((effort) => (
        <option key={effort} value={effort}>
          {chosen?.defaultEffort === effort ? `${effort} (default)` : effort}
        </option>
      ))}
    </select>
  );
}
