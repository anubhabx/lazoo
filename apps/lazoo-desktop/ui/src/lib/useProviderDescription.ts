import { useCallback, useEffect, useSyncExternalStore } from "react";

import type { Bridge } from "./bridge";
import { asFailure } from "./bridge";
import { useBridge } from "./context";
import type { ProviderDescription, RpcFailure } from "./protocol";

export interface DescriptionEntry {
  data: ProviderDescription | null;
  error: RpcFailure | null;
  /** A request is in flight. Earlier data, if any, stays readable meanwhile. */
  loading: boolean;
  /** When the last request settled; 0 means none has yet. */
  at: number;
}

const EMPTY: DescriptionEntry = {
  data: null,
  error: null,
  loading: false,
  at: 0,
};
/** Older than this and a newly mounted picker asks again. */
const STALE_MS = 60_000;

interface Cache {
  entries: Map<string, DescriptionEntry>;
  running: Map<string, Promise<DescriptionEntry>>;
  /** Bumped when a login's credential changes; older requests then stand down. */
  epochs: Map<string, number>;
}

// One cache per bridge, so every picker for one login shares one request and
// a test's bridge never sees another test's answer.
const caches = new WeakMap<Bridge, Cache>();
const listeners = new Set<() => void>();

function cacheOf(bridge: Bridge): Cache {
  let cache = caches.get(bridge);
  if (!cache) {
    cache = { entries: new Map(), running: new Map(), epochs: new Map() };
    caches.set(bridge, cache);
  }
  return cache;
}

const keyOf = (provider: string, accountId: string | null) =>
  `${provider}|${accountId ?? ""}`;

function publish(cache: Cache, key: string, entry: DescriptionEntry) {
  cache.entries.set(key, entry);
  for (const listener of listeners) listener();
}

/**
 * Forget what is known about one login because its credential just changed.
 * A request still running for it can neither be joined nor publish its answer,
 * and a later failure cannot fall back to the old description.
 */
export function forgetDescription(
  bridge: Bridge,
  provider: string,
  accountId: string | null,
) {
  const cache = cacheOf(bridge);
  const key = keyOf(provider, accountId);
  cache.epochs.set(key, (cache.epochs.get(key) ?? 0) + 1);
  cache.running.delete(key);
  publish(cache, key, EMPTY);
}

/**
 * Ask the harness what one login can do. A request already running for the
 * same login is shared; `refresh` bypasses the daemon's own ten-minute cache.
 */
export function describeProvider(
  bridge: Bridge,
  provider: string,
  accountId: string | null = null,
  refresh = false,
): Promise<DescriptionEntry> {
  const cache = cacheOf(bridge);
  const key = keyOf(provider, accountId);
  const running = cache.running.get(key);
  if (running) return running;
  const epoch = cache.epochs.get(key) ?? 0;
  const previous = cache.entries.get(key) ?? EMPTY;
  publish(cache, key, { ...previous, loading: true });
  const task = bridge
    .call<ProviderDescription>("provider.describe", {
      provider,
      accountId,
      refresh,
    })
    .then((data) => ({ data, error: null, loading: false, at: Date.now() }))
    .catch((failure: unknown): DescriptionEntry => ({
      data: previous.data,
      error: asFailure(failure),
      loading: false,
      at: Date.now(),
    }))
    .then((entry) => {
      // The credential changed while this ran: its answer describes the old one.
      if ((cache.epochs.get(key) ?? 0) !== epoch) return entry;
      cache.running.delete(key);
      publish(cache, key, entry);
      return entry;
    });
  cache.running.set(key, task);
  return task;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What one login can do: its identity, models and usage windows. */
export function useProviderDescription(
  provider: string | null | undefined,
  accountId: string | null = null,
) {
  const bridge = useBridge();
  const key = provider ? keyOf(provider, accountId) : null;
  const entry = useSyncExternalStore(subscribe, () =>
    key ? (cacheOf(bridge).entries.get(key) ?? EMPTY) : EMPTY,
  );
  useEffect(() => {
    if (!provider || !key) return;
    const known = cacheOf(bridge).entries.get(key);
    if (!known || (!known.loading && Date.now() - known.at > STALE_MS))
      void describeProvider(bridge, provider, accountId);
  }, [bridge, provider, accountId, key]);
  const refresh = useCallback(
    () =>
      provider
        ? describeProvider(bridge, provider, accountId, true)
        : Promise.resolve(EMPTY),
    [bridge, provider, accountId],
  );
  return {
    data: entry.data,
    error: entry.error,
    loading: entry.loading || (entry.at === 0 && Boolean(provider)),
    refresh,
  };
}
