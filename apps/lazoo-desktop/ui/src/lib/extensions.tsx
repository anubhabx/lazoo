// Small pieces the Skills and Plugins pages share. These RPCs carry no
// idempotency key (the daemon rejects unknown fields); the ledger revision
// fences every change, so the pages call the bridge directly.

import { useEffect, useRef } from "react";

import { useAppState, useStore } from "./context";
import type {
  ExtensionErrorBody,
  ExtensionPending,
  ExtensionTarget,
  RpcFailure,
  SkillInventoryEntry,
} from "./protocol";
import type { ExtensionIntent } from "./store";
import { middleTruncate, providerLabel } from "./util";

/** The five harnesses, in the order every extension page lists them. */
export const EXTENSION_PROVIDERS = [
  "claude-code",
  "codex",
  "github-copilot",
  "opencode",
  "antigravity",
];

/** Re-read whenever a `skill.changed` or `plugin.changed` event has arrived. */
export function useExtensionSync(reload: () => void) {
  const { extensionTick } = useAppState();
  const seen = useRef(extensionTick);
  useEffect(() => {
    if (seen.current === extensionTick) return;
    seen.current = extensionTick;
    reload();
  }, [extensionTick, reload]);
}

/** Open a dialog the command palette asked for, once. */
export function useExtensionIntent(intent: ExtensionIntent, open: () => void) {
  const store = useStore();
  const { extensionIntent } = useAppState();
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (extensionIntent !== intent) return;
    store.clearExtensionIntent();
    openRef.current();
  }, [extensionIntent, intent, store]);
}

/** A failure in the composer error style: the code in mono, then the message. */
export function ErrorLine({
  error,
  quiet = false,
}: {
  error: RpcFailure | ExtensionErrorBody | null;
  /** Inside something that is already an alert. */
  quiet?: boolean;
}) {
  if (!error) return null;
  return (
    <p className="ext-error" role={quiet ? undefined : "alert"}>
      <code>{error.code}</code> {error.message}
    </p>
  );
}

export function isStale(error: { code: string }): boolean {
  return (
    error.code === "LZ-EXTENSION-STALE" || error.code === "LZ-EXTENSION-DRIFT"
  );
}

export const isExpired = (error: { code: string }) =>
  error.code === "LZ-EXTENSION-PREVIEW-EXPIRED";

export function targetKey(target: ExtensionTarget): string {
  return `${target.provider}:${target.accountId ?? "personal"}`;
}

export function sameTarget(a: ExtensionTarget, b: ExtensionTarget): boolean {
  return targetKey(a) === targetKey(b);
}

/** The wire form: a personal harness omits `accountId`. */
export function targetParam(target: ExtensionTarget): ExtensionTarget {
  return target.accountId
    ? { provider: target.provider, accountId: target.accountId }
    : { provider: target.provider };
}

export function targetLabel(
  target: ExtensionTarget,
  profiles: ReadonlyMap<string, string>,
): string {
  const harness = providerLabel(target.provider);
  if (!target.accountId) return `${harness} · Personal`;
  return `${harness} · ${profiles.get(target.accountId) ?? `Profile ${target.accountId.slice(0, 8)}`}`;
}

/** Windows' verbatim prefix is noise to a person and trips path parsing. */
export function cleanPath(path: string): string {
  return path.replace(/^\\\\\?\\/, "");
}

/** The user's home folder written as `~`. */
export function homePath(path: string): string {
  return cleanPath(path).replace(/^[A-Za-z]:\\Users\\[^\\]+/i, "~");
}

export function parentPath(path: string): string {
  const clean = cleanPath(path);
  const index = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  return index > 0 ? clean.slice(0, index) : clean;
}

export function displayPath(path: string, max = 56): string {
  return middleTruncate(homePath(path), max);
}

/** Every filesystem path an open or interrupted ledger entry names. */
export function pendingPaths(pending: ExtensionPending | null): string[] {
  if (!pending) return [];
  const found = new Set<string>();
  const visit = (value: unknown, key: string, depth: number) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === "string") {
      if (key === "journal" || key === "backupDirectory") found.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, key, depth + 1);
    } else if (typeof value === "object") {
      for (const [name, child] of Object.entries(value))
        visit(child, name, depth + 1);
    }
  };
  visit(pending, "", 0);
  return [...found];
}

/** A command as one line, quoting arguments that need it. */
export function commandLine(args: string[]): string {
  return args
    .map((arg) => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg))
    .join(" ");
}

// ---- skills on this computer ---------------------------------------------------

/** `skill.adopt` takes at most this many items per call. */
export const ADOPT_BATCH = 256;

/** One real folder holding a skill, as `skill.adopt` can keep it. */
export interface SkillCopy {
  canonicalPath: string;
  checksum: string;
  modifiedAt: string | null;
  fileCount: number | null;
  bytes: number | null;
}

/** One name, however many harnesses and folders show it. */
export interface ComputerSkill {
  name: string;
  description: string;
  origin: NonNullable<SkillInventoryEntry["origin"]>;
  /** Every harness that sees it, in the order the pages list them. */
  providers: string[];
  /** Each folder, once, with the harnesses that read it. */
  places: {
    path: string;
    kind: SkillInventoryEntry["kind"];
    providers: string[];
  }[];
  /** Distinct real folders; links to one folder are one copy. */
  copies: SkillCopy[];
  /** The checksum of every copy listed, whichever one is kept. */
  seen: string[];
  differ: boolean;
  adoptable: boolean;
  /** The daemon says it cannot be moved: it stays where it is. */
  held: boolean;
  /** Why, when the daemon gave a reason. */
  reason: string | null;
  /** Folders that become links when the skill is brought in. */
  folders: number;
}

/** One folder, one key: harnesses report the same folder with either slash. */
export const pathKey = (path: string) =>
  cleanPath(path).replaceAll("/", "\\").toLowerCase();

const byProvider = (a: string, b: string) => {
  const rank = (value: string) => {
    const index = EXTENSION_PROVIDERS.indexOf(value);
    return index < 0 ? EXTENSION_PROVIDERS.length : index;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
};

/** The unmanaged inventory as one row per skill name. */
export function groupComputerSkills(
  inventory: SkillInventoryEntry[],
): ComputerSkill[] {
  const managed = new Set(
    inventory.filter((e) => e.managed).map((e) => pathKey(e.canonicalPath)),
  );
  // An older daemon does not say what can be adopted; then nothing is offered.
  const known = inventory.some((e) => e.adoptable !== undefined);
  const groups = new Map<string, SkillInventoryEntry[]>();
  for (const entry of inventory) {
    if (entry.managed || managed.has(pathKey(entry.canonicalPath))) continue;
    groups.set(entry.name, [...(groups.get(entry.name) ?? []), entry]);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, entries]) => {
      const usable = entries.filter(
        (e) => !known || (e.adoptable === true && e.checksum !== null),
      );
      const real = usable.filter((e) => e.kind === "real-dir");
      const copies = new Map<string, SkillCopy>();
      for (const e of real.length ? real : usable)
        if (!copies.has(pathKey(e.canonicalPath)))
          copies.set(pathKey(e.canonicalPath), {
            canonicalPath: e.canonicalPath,
            checksum: e.checksum ?? "",
            modifiedAt: e.modifiedAt ?? null,
            fileCount: e.fileCount,
            bytes: e.bytes,
          });
      const kept = [...copies.values()];
      const places = new Map<string, ComputerSkill["places"][number]>();
      const providers = new Set<string>();
      for (const e of entries) {
        const seen = [e.provider, ...e.alsoVisibleTo.map((t) => t.provider)];
        seen.forEach((provider) => providers.add(provider));
        const place = places.get(pathKey(e.path)) ?? {
          path: e.path,
          kind: e.kind,
          providers: [],
        };
        place.providers = [...new Set([...place.providers, ...seen])].sort(
          byProvider,
        );
        places.set(pathKey(e.path), place);
      }
      return {
        name,
        description: entries[0]!.description,
        origin: entries[0]!.origin ?? "personal",
        providers: [...providers].sort(byProvider),
        places: [...places.values()],
        copies: kept,
        seen: [
          ...new Set(
            usable.flatMap((e) => (e.checksum === null ? [] : [e.checksum])),
          ),
        ],
        differ: new Set(kept.map((c) => c.checksum)).size > 1,
        adoptable: known && kept.length > 0,
        held: known && kept.length === 0,
        reason: entries.find((e) => e.problems.length)?.problems[0] ?? null,
        // The daemon replaces the folders of adoptable entries only; an alias
        // inside a collection that leads to the same copy stays as it is.
        folders: new Set(usable.map((e) => pathKey(e.path))).size,
      };
    });
}

/**
 * The copy to keep unless the person picks another: the most recently changed,
 * to the millisecond. On a tie the lower path wins, as in `lazooctl`, so a
 * rerun picks the same copy whatever order the daemon listed them in.
 */
export function newestCopy(copies: SkillCopy[]): SkillCopy {
  const time = (copy: SkillCopy) => Date.parse(copy.modifiedAt ?? "") || 0;
  return copies.reduce((best, copy) =>
    time(copy) > time(best) ||
    (time(copy) === time(best) && copy.canonicalPath < best.canonicalPath)
      ? copy
      : best,
  );
}

export function matchesFilter(
  skill: { name: string; description: string },
  query: string,
): boolean {
  const text = query.trim().toLowerCase();
  return (
    !text ||
    skill.name.toLowerCase().includes(text) ||
    skill.description.toLowerCase().includes(text)
  );
}
