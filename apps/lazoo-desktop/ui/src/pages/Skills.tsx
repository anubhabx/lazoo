import { ChevronRight, Ellipsis } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { FolderField } from "../components/FolderField";
import {
  Badge,
  Button,
  Dialog,
  Field,
  Menu,
  Segmented,
  Empty,
  Page,
  PageHeader,
  Section,
  TableSkeleton,
} from "../components/primitives";
import { asFailure } from "../lib/bridge";
import { useAppState, useBridge } from "../lib/context";
import {
  ADOPT_BATCH,
  EXTENSION_PROVIDERS,
  ErrorLine,
  cleanPath,
  displayPath,
  groupComputerSkills,
  homePath,
  isExpired,
  isStale,
  matchesFilter,
  newestCopy,
  parentPath,
  pathKey,
  pendingPaths,
  sameTarget,
  useExtensionIntent,
  useExtensionSync,
  type ComputerSkill,
} from "../lib/extensions";
import type {
  ExposureMode,
  LibrarySkill,
  RpcFailure,
  SkillAdoptItem,
  SkillExposure,
  SkillInfo,
  SkillListResult,
  SkillMutationResult,
  SkillOutcome,
  SkillPreview,
  SkillSource,
  SkillSourceKind,
} from "../lib/protocol";
import { Failure, useRead } from "../lib/useRead";
import {
  formatBytes,
  middleTruncate,
  providerLabel,
  untilTime,
} from "../lib/util";

type Call<T> = { ok: true; value: T } | { ok: false; error: RpcFailure };

async function attempt<T>(run: () => Promise<T>): Promise<Call<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error: asFailure(error) };
  }
}

const SHORT_LABEL: Record<string, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  "github-copilot": "Copilot",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

const SOURCE_KINDS: {
  value: SkillSourceKind;
  label: string;
  placeholder: string;
}[] = [
  {
    value: "skills-sh",
    label: "skills.sh",
    placeholder: "https://skills.sh/owner/repo",
  },
  {
    value: "github",
    label: "GitHub",
    placeholder:
      "owner/repo or https://github.com/owner/repo/tree/main/skills/x",
  },
  {
    value: "git",
    label: "Git URL",
    placeholder: "https://host/org/repo.git",
  },
  {
    value: "local",
    label: "Folder",
    placeholder: "C:\\path\\to\\skill-or-repo",
  },
];

const OUTCOME_SUMMARY: Record<string, string> = {
  "skill.install": "Installed.",
  "skill.update": "Updated.",
  "skill.expose": "Added to the harness.",
  "skill.unexpose": "Removed from the harness.",
  "skill.remove": "Removed from the library.",
};

/** Why a skill on this computer cannot be moved into the library. */
const WHY_NOT: Record<string, string> = {
  harness: "Built in",
  synced: "Synced from your account",
  collection: "Inside a linked repository",
  personal: "Cannot be moved",
};

const STALE_MESSAGE =
  "Skills changed since this page loaded. The list is current again; try once more.";

/** `owner/repo` for GitHub-shaped sources, the path or URL otherwise. */
export function sourceLabel(source: SkillSource): string {
  const text = source.source.trim();
  const github = text.match(
    /^(?:https?:\/\/)?(?:www\.)?(?:github\.com|skills\.sh)\/([^/\s]+)\/([^/\s#?]+)/i,
  );
  if (github) return `${github[1]}/${github[2]!.replace(/\.git$/i, "")}`;
  if (source.sourceKind === "github") {
    const short = text.match(/^([\w.-]+)\/([\w.-]+)/);
    if (short) return `${short[1]}/${short[2]}`;
  }
  if (source.sourceKind === "local") return displayPath(text, 44);
  return middleTruncate(
    text.replace(/^https?:\/\//i, "").replace(/\.git$/i, ""),
    44,
  );
}

function modeFor(name: string, list: SkillListResult): ExposureMode {
  return list.exposures.find((entry) => entry.name === name)?.mode ?? "link";
}

/** "Codex, Copilot and Antigravity". */
function listWords(items: string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : (items[0] ?? "");
}

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`;
}

interface SharedFolder {
  /** Where the link sits, such as `~/.agents/skills`. */
  folder: string;
  /** Every harness that reads that folder. */
  providers: string[];
  exposure: SkillExposure;
}

/** Every harness that reads the folder a link sits in. */
function readersOf(exposure: SkillExposure, list: SkillListResult): string[] {
  const readers = new Set([exposure.target.provider]);
  for (const entry of list.inventory)
    if (pathKey(entry.path) === pathKey(exposure.path))
      readers.add(entry.provider);
  return EXTENSION_PROVIDERS.filter((provider) => readers.has(provider));
}

/** The links a harness's switch controls: its own folder's, never one other harnesses share. */
function ownLinks(
  skill: LibrarySkill,
  list: SkillListResult,
  provider: string,
): SkillExposure[] {
  const own = new Set(
    list.targets
      .filter((target) => target.target.provider === provider)
      .map((target) => pathKey(target.exposureDirectory ?? "")),
  );
  return list.exposures.filter(
    (entry) =>
      entry.name === skill.name &&
      entry.target.provider === provider &&
      (!entry.shared || own.has(pathKey(parentPath(entry.path)))),
  );
}

function sharedFolderOf(
  exposure: SkillExposure,
  list: SkillListResult,
): SharedFolder {
  return {
    folder: homePath(parentPath(exposure.path)).replaceAll("\\", "/"),
    providers: readersOf(exposure, list),
    exposure,
  };
}

/** The links in folders no single harness owns, such as `~/.agents/skills`; one per folder. */
function sharedLinks(
  skill: LibrarySkill,
  list: SkillListResult,
): SharedFolder[] {
  return list.exposures
    .filter(
      (entry) =>
        entry.name === skill.name &&
        entry.shared &&
        !ownLinks(skill, list, entry.target.provider).includes(entry),
    )
    .map((exposure) => sharedFolderOf(exposure, list));
}

/**
 * The shared folder each harness reaches a library skill through, if it does.
 * This is who can see the skill, so a harness's own link counts too: Claude's
 * link in `~/.claude/skills` is how OpenCode sees the skill, though only
 * Claude's switch controls it.
 */
function sharedFolders(
  skill: LibrarySkill,
  list: SkillListResult,
): Map<string, SharedFolder> {
  const found = new Map<string, SharedFolder>();
  for (const exposure of list.exposures) {
    if (exposure.name !== skill.name || !exposure.shared) continue;
    const shared = sharedFolderOf(exposure, list);
    for (const provider of shared.providers)
      if (!found.has(provider)) found.set(provider, shared);
  }
  return found;
}

/** Harnesses that reach a managed skill through a shared folder, not through Lazoo. */
export function alsoVisible(
  skill: LibrarySkill,
  list: SkillListResult,
): string | null {
  const exposed = new Set([
    ...list.exposures
      .filter((entry) => entry.name === skill.name)
      .map((entry) => entry.target.provider),
    ...sharedFolders(skill, list).keys(),
  ]);
  const found = new Map<string, string | null>();
  for (const entry of list.inventory) {
    if (!entry.managed || entry.name !== skill.name) continue;
    for (const target of entry.alsoVisibleTo) {
      if (exposed.has(target.provider) || found.has(target.provider)) continue;
      const seen = list.inventory.find(
        (other) =>
          other.name === skill.name &&
          sameTarget(other.target, target) &&
          other.canonicalPath === entry.canonicalPath,
      );
      found.set(
        target.provider,
        seen ? homePath(parentPath(seen.path)).replaceAll("\\", "/") : null,
      );
    }
  }
  if (!found.size) return null;
  const parts = [...found].map(
    ([provider, path]) =>
      `${providerLabel(provider)}${path ? ` through ${path}` : ""}`,
  );
  return `Also visible to ${parts.join(", ")}`;
}

/** "159 skills. 6 have separate copies, 4 of those differ." */
function countLine(rows: ComputerSkill[]): string {
  const many = rows.filter((row) => row.copies.length > 1);
  const differ = many.filter((row) => row.differ).length;
  let line = `${plural(rows.length, "skill")}.`;
  if (many.length) {
    line += ` ${many.length} ${many.length === 1 ? "has" : "have"} separate copies`;
    if (differ)
      line += `, ${differ} of those ${differ === 1 ? "differs" : "differ"}`;
    line += ".";
  }
  return line;
}

function OutcomeNote({ outcome }: { outcome: SkillOutcome }) {
  if (outcome.status === "applied") {
    return (
      <p className="meta" role="status">
        {OUTCOME_SUMMARY[outcome.method] ?? "Done."} Running sessions pick this
        up after they restart.
      </p>
    );
  }
  return (
    <div className="ext-note" role="alert" data-tone="warning">
      <strong>
        {outcome.status === "rolled-back"
          ? "Rolled back. Nothing was changed."
          : "Changes are paused."}
      </strong>
      {outcome.status === "recovery-needed" ? (
        <span>
          The change could not be undone cleanly. Nothing more can change until
          this folder is checked: <code>{outcome.backupDirectory}</code>
        </span>
      ) : null}
      <ErrorLine error={outcome.error} quiet />
    </div>
  );
}

function withMember(
  current: ReadonlySet<string>,
  value: string,
  on: boolean,
): ReadonlySet<string> {
  const next = new Set(current);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}

export function SkillsPage() {
  const bridge = useBridge();
  const { extensionBusy } = useAppState();
  const read = useRead<SkillListResult>("skill.list", { paged: true });
  useExtensionSync(read.reload);
  const list = read.data;
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<RpcFailure | null>(null);
  const [outcome, setOutcome] = useState<SkillOutcome | null>(null);
  const [bulkNote, setBulkNote] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [updating, setUpdating] = useState<LibrarySkill | null>(null);
  const [removing, setRemoving] = useState<LibrarySkill | null>(null);
  const [unsharing, setUnsharing] = useState<{
    skill: LibrarySkill;
    shared: SharedFolder;
  } | null>(null);
  const [adopting, setAdopting] = useState<ComputerSkill[] | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [libPicked, setLibPicked] = useState<ReadonlySet<string>>(new Set());

  useExtensionIntent("add-skills", () => setAdding(true));

  const paused = Boolean(list?.pending) && !extensionBusy;
  const blocked = extensionBusy || working || Boolean(list?.pending);

  function onApplied(result: SkillOutcome) {
    setOutcome(result);
    setNotice(null);
    read.reload();
  }

  function onFailure(error: RpcFailure) {
    setOutcome(null);
    if (isStale(error)) {
      read.reload();
      setNotice({ code: error.code, message: STALE_MESSAGE });
    } else {
      setNotice(error);
    }
  }

  async function change(method: string, params: Record<string, unknown>) {
    if (!list) return;
    setWorking(true);
    setBulkNote(null);
    const result = await attempt(() =>
      bridge.call<SkillMutationResult>(method, {
        ...params,
        expectedRevision: list.revision,
      }),
    );
    setWorking(false);
    if (result.ok) onApplied(result.value.outcome);
    else onFailure(result.error);
  }

  /** Removes exactly the links named, never everything a harness has under that name. */
  const unlink = (skill: LibrarySkill, links: SkillExposure[]) =>
    change("skill.unexpose", {
      name: skill.name,
      paths: links.map((entry) => entry.path),
    });

  async function toggle(skill: LibrarySkill, provider: string, on: boolean) {
    if (!list) return;
    if (!on) return unlink(skill, ownLinks(skill, list, provider));
    return change("skill.expose", {
      name: skill.name,
      providers: [provider],
      mode: modeFor(skill.name, list),
    });
  }

  /** Turn one harness on for several skills, one call each, stopping at the first failure. */
  async function showIn(skills: LibrarySkill[], provider: string) {
    if (!list) return;
    const todo = skills.filter(
      (skill) =>
        !list.exposures.some(
          (entry) =>
            entry.name === skill.name && entry.target.provider === provider,
        ) && !sharedFolders(skill, list).has(provider),
    );
    const label = providerLabel(provider);
    setWorking(true);
    setBulkNote(null);
    let revision = list.revision;
    let done = 0;
    let last: SkillOutcome | null = null;
    let failure: RpcFailure | null = null;
    for (const skill of todo) {
      const result = await attempt(() =>
        bridge.call<SkillMutationResult>("skill.expose", {
          name: skill.name,
          providers: [provider],
          mode: modeFor(skill.name, list),
          expectedRevision: revision,
        }),
      );
      if (!result.ok) {
        failure = result.error;
        break;
      }
      revision = result.value.revision;
      last = result.value.outcome;
      if (last.status !== "applied") break;
      done += 1;
    }
    setWorking(false);
    if (failure) {
      onFailure(failure);
      // A stale failure already re-reads; any other one leaves earlier calls unread.
      if (done && !isStale(failure)) read.reload();
    } else if (last) onApplied(last);
    else read.reload();
    setBulkNote(
      !todo.length
        ? `Those skills are already in ${label}.`
        : done === todo.length
          ? `Showed ${plural(done, "skill")} in ${label}.`
          : `Showed ${done} of ${todo.length} in ${label} before it stopped.`,
    );
    if (done === todo.length) setLibPicked(new Set());
  }

  const computer = useMemo(
    () => groupComputerSkills(list?.inventory ?? []),
    [list],
  );
  const shown = useMemo(
    () => computer.filter((row) => matchesFilter(row, query)),
    [computer, query],
  );
  const fixed = useMemo(() => shown.filter((row) => row.held), [shown]);
  const listed = useMemo(() => shown.filter((row) => !row.held), [shown]);
  const movable = useMemo(
    () => listed.filter((row) => row.adoptable),
    [listed],
  );
  const chosen = computer.filter(
    (row) => row.adoptable && picked.has(row.name),
  );
  const library = useMemo(
    () => (list?.library ?? []).filter((skill) => matchesFilter(skill, query)),
    [list, query],
  );
  const libChosen = library.filter((skill) => libPicked.has(skill.name));
  const nativeProviders = EXTENSION_PROVIDERS.filter((provider) =>
    list?.targets.some(
      (target) =>
        target.target.provider === provider &&
        target.compatibility === "Native",
    ),
  );
  const allPicked = library.length > 0 && libChosen.length === library.length;

  // Rows are memoised: a tick in the filter box must not re-render 160 of them.
  const pick = useCallback(
    (name: string, on: boolean) =>
      setPicked((current) => withMember(current, name, on)),
    [],
  );
  const pickLibrary = useCallback(
    (name: string, on: boolean) =>
      setLibPicked((current) => withMember(current, name, on)),
    [],
  );
  const unshare = useCallback(
    (skill: LibrarySkill, shared: SharedFolder) =>
      setUnsharing({ skill, shared }),
    [],
  );
  const toggleRef = useLatest(toggle);
  const onToggle = useCallback(
    (skill: LibrarySkill, provider: string, on: boolean) =>
      void toggleRef.current(skill, provider, on),
    [toggleRef],
  );

  return (
    <Page>
      <PageHeader
        title="Skills"
        description="Skills work the same in every harness. Lazoo keeps one copy and links it into the harnesses you choose."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add skills
          </Button>
        }
      />
      <Failure error={read.error} />
      {read.error ? (
        <Button onClick={read.reload}>Retry loading skills</Button>
      ) : null}

      {paused && list ? (
        <div className="ext-note" role="alert" data-tone="warning">
          <strong>Changes are paused.</strong>
          <span>
            An earlier change did not finish. Skills cannot change until these
            paths are checked:
          </span>
          {pendingPaths(list.pending).map((path) => (
            <code key={path}>{path}</code>
          ))}
        </div>
      ) : null}
      {extensionBusy ? (
        <p className="meta" role="status">
          A change is in progress. Controls return when it finishes.
        </p>
      ) : null}
      <ErrorLine error={notice} />
      {bulkNote ? (
        <p className="meta" role="status">
          {bulkNote}
        </p>
      ) : null}
      {outcome ? <OutcomeNote outcome={outcome} /> : null}

      {(list?.library.length ?? 0) + computer.length >= 8 || query !== "" ? (
        <input
          type="search"
          className="input ext-filter"
          aria-label="Filter skills"
          placeholder="Filter by name or description"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}

      <Section
        label="Library"
        title="Library"
        actions={
          (list?.library.length ?? 0) > 1 ? (
            <div className="ext-bulk">
              {libChosen.length ? (
                <div role="group" aria-label="Show selected skills in">
                  <span className="meta">Show {libChosen.length} in</span>
                  {nativeProviders.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className="harness-toggle"
                      aria-label={`Show selected in ${providerLabel(provider)}`}
                      disabled={blocked}
                      onClick={() => void showIn(libChosen, provider)}
                    >
                      <span
                        className="harness-toggle__swatch"
                        style={{ background: `var(--lz-provider-${provider})` }}
                        aria-hidden="true"
                      />
                      {SHORT_LABEL[provider]}
                    </button>
                  ))}
                </div>
              ) : null}
              <Button
                variant="ghost"
                onClick={() =>
                  setLibPicked(
                    allPicked
                      ? new Set()
                      : new Set(library.map((skill) => skill.name)),
                  )
                }
              >
                {allPicked ? "Select none" : "Select all"}
              </Button>
            </div>
          ) : null
        }
      >
        {list?.library.length ? (
          library.length ? (
            <div className="ext-list" role="list" aria-label="Library skills">
              {library.map((skill) => (
                <LibraryRow
                  key={skill.name}
                  skill={skill}
                  list={list}
                  blocked={blocked}
                  checked={libPicked.has(skill.name)}
                  onPick={pickLibrary}
                  onToggle={onToggle}
                  onUpdate={setUpdating}
                  onRemove={setRemoving}
                  onUnshare={unshare}
                />
              ))}
            </div>
          ) : (
            <p className="meta">No library skills match.</p>
          )
        ) : list ? (
          <Empty
            compact
            title="No skills in the library yet"
            detail="Add skills from skills.sh, GitHub, a Git URL or a folder."
          />
        ) : read.error ? null : (
          <TableSkeleton rows={2} />
        )}
        {list?.problems.map((problem) => (
          <p
            className="meta"
            key={`${problem.path}:${problem.reason}`}
            title={problem.path}
          >
            {problem.reason} ·{" "}
            <span className="mono">{displayPath(problem.path)}</span>
          </p>
        ))}
      </Section>

      {computer.length ? (
        <Section
          label="On this computer"
          title="On this computer"
          description="Skills the harnesses already see that Lazoo does not manage."
          actions={
            movable.length || chosen.length ? (
              <Button
                variant="primary"
                disabled={blocked}
                onClick={() => setAdopting(chosen.length ? chosen : movable)}
              >
                {chosen.length
                  ? `Bring ${chosen.length} into library`
                  : query.trim()
                    ? `Bring ${movable.length} shown into library`
                    : "Bring all into library"}
              </Button>
            ) : null
          }
        >
          <p className="meta" role="status">
            {countLine(shown)}
          </p>
          {listed.length ? (
            <div
              className="ext-list"
              role="list"
              aria-label="Skills on this computer"
            >
              {listed.map((row) => (
                <ComputerRow
                  key={row.name}
                  skill={row}
                  checked={picked.has(row.name)}
                  onPick={pick}
                />
              ))}
            </div>
          ) : null}
          {fixed.length ? <ManagedGroup rows={fixed} /> : null}
          {!shown.length ? <p className="meta">No skills match.</p> : null}
        </Section>
      ) : null}

      <AddSkillsDialog
        open={adding}
        list={list}
        blocked={blocked}
        onClose={() => setAdding(false)}
        onReload={read.reload}
      />
      <AdoptDialog
        skills={adopting}
        list={list}
        blocked={blocked}
        onClose={() => setAdopting(null)}
        onDone={() => setPicked(new Set())}
        onReload={read.reload}
      />
      <UpdateDialog
        skill={updating}
        list={list}
        blocked={blocked}
        onClose={() => setUpdating(null)}
        onApplied={onApplied}
        onReload={read.reload}
      />
      <RemoveDialog
        skill={removing}
        list={list}
        blocked={blocked}
        onClose={() => setRemoving(null)}
        onApplied={onApplied}
        onFailure={onFailure}
      />
      <UnshareDialog
        target={unsharing}
        blocked={blocked}
        onClose={() => setUnsharing(null)}
        onConfirm={(skill, link) => {
          setUnsharing(null);
          void unlink(skill, [link]);
        }}
      />
    </Page>
  );
}

/** A ref that always holds the latest value, so a stable callback can call it. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

const LibraryRow = memo(function LibraryRow({
  skill,
  list,
  blocked,
  checked,
  onPick,
  onToggle,
  onUpdate,
  onRemove,
  onUnshare,
}: {
  skill: LibrarySkill;
  list: SkillListResult;
  blocked: boolean;
  checked: boolean;
  onPick: (name: string, on: boolean) => void;
  onToggle: (skill: LibrarySkill, provider: string, on: boolean) => void;
  onUpdate: (skill: LibrarySkill) => void;
  onRemove: (skill: LibrarySkill) => void;
  onUnshare: (skill: LibrarySkill, shared: SharedFolder) => void;
}) {
  const also = useMemo(() => alsoVisible(skill, list), [skill, list]);
  const shared = useMemo(() => sharedFolders(skill, list), [skill, list]);
  const folders = useMemo(() => sharedLinks(skill, list), [skill, list]);
  const revision = skill.resolvedRevision?.slice(0, 7);
  return (
    <div className="ext-row ext-row--pick ext-row--library" role="listitem">
      <span className="ext-row__check">
        <input
          type="checkbox"
          checked={checked}
          aria-label={`Select ${skill.name}`}
          onChange={(event) => onPick(skill.name, event.target.checked)}
        />
      </span>
      <div className="ext-row__main">
        <span className="ext-row__name mono" title={skill.name}>
          {skill.name}
        </span>
        <span className="ext-row__desc">{skill.description}</span>
        <span className="meta">
          {sourceLabel(skill.source)}
          {revision ? (
            <>
              {" "}
              · <span className="mono">{revision}</span>
            </>
          ) : null}
        </span>
      </div>
      <div
        className="ext-row__toggles"
        role="group"
        aria-label={`Harnesses for ${skill.name}`}
      >
        {EXTENSION_PROVIDERS.map((provider) => {
          const exposure = ownLinks(skill, list, provider)[0];
          const others = exposure
            ? readersOf(exposure, list).filter((entry) => entry !== provider)
            : [];
          const native = list.targets.some(
            (target) =>
              target.target.provider === provider &&
              target.compatibility === "Native",
          );
          const through = exposure ? undefined : shared.get(provider);
          // A link another harness's switch controls has no menu entry.
          const owner =
            through &&
            ownLinks(skill, list, through.exposure.target.provider).includes(
              through.exposure,
            )
              ? through.exposure.target.provider
              : null;
          return (
            <button
              key={provider}
              type="button"
              className="harness-toggle"
              aria-pressed={Boolean(exposure || through)}
              aria-disabled={through ? true : undefined}
              aria-label={`${providerLabel(provider)} for ${skill.name}`}
              title={
                through
                  ? `Linked through ${through.folder}, which ${listWords(through.providers.map(providerLabel))} all read. ${owner ? `Turn ${providerLabel(owner)} off` : "Use the row menu"} to remove it from all of them.`
                  : !native
                    ? `${providerLabel(provider)} has no skills folder Lazoo can use`
                    : exposure
                      ? `${exposure.mode === "link" ? "Linked" : "Copied"} into ${providerLabel(provider)}${others.length ? `. ${listWords(others.map(providerLabel))} ${others.length === 1 ? "reads" : "read"} this folder too` : ""}`
                      : `Not in ${providerLabel(provider)}`
              }
              disabled={blocked || (!native && !through)}
              onClick={() =>
                through ? undefined : onToggle(skill, provider, !exposure)
              }
            >
              <span
                className="harness-toggle__swatch"
                style={{ background: `var(--lz-provider-${provider})` }}
                aria-hidden="true"
              />
              {SHORT_LABEL[provider]}
              {exposure?.mode === "copy" ? (
                <span className="harness-toggle__mode">copy</span>
              ) : null}
            </button>
          );
        })}
      </div>
      <span className="ext-row__menu">
        <Menu
          label={`More for ${skill.name}`}
          items={[
            ...(skill.adopted
              ? []
              : [
                  {
                    label: "Update",
                    onSelect: () => onUpdate(skill),
                    disabled: blocked,
                  },
                ]),
            ...folders.map((entry) => ({
              label:
                folders.length > 1
                  ? `Remove from ${entry.folder}`
                  : "Remove from shared folder",
              onSelect: () => onUnshare(skill, entry),
              disabled: blocked,
            })),
            {
              label: "Remove",
              danger: true,
              onSelect: () => onRemove(skill),
              disabled: blocked,
            },
          ]}
        >
          <Ellipsis size={14} aria-hidden="true" />
        </Menu>
      </span>
      {also ? <p className="meta ext-row__note">{also}</p> : null}
      {skill.problems.map((problem) => (
        <p className="meta ext-row__note" key={problem}>
          {problem}
        </p>
      ))}
    </div>
  );
});

const ComputerRow = memo(function ComputerRow({
  skill,
  checked,
  onPick,
}: {
  skill: ComputerSkill;
  checked: boolean;
  onPick?: (name: string, on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const placesId = useId();
  const note = skill.held
    ? (skill.origin === "personal" && skill.reason) || WHY_NOT[skill.origin]
    : skill.copies.length > 1
      ? `${skill.copies.length} ${skill.differ ? "copies that differ" : "separate copies"}`
      : null;
  return (
    <div className="ext-row ext-row--pick" role="listitem">
      <span className="ext-row__check">
        {skill.adoptable && onPick ? (
          <input
            type="checkbox"
            checked={checked}
            aria-label={`Select ${skill.name}`}
            onChange={(event) => onPick(skill.name, event.target.checked)}
          />
        ) : null}
      </span>
      <div className="ext-row__main">
        <span className="ext-row__name mono" title={skill.name}>
          {skill.name}
        </span>
        <span className="ext-row__desc">{skill.description}</span>
        {note ? (
          <span>
            <Badge tone={skill.differ ? "warning" : "neutral"}>{note}</Badge>
          </span>
        ) : null}
      </div>
      <span className="ext-row__seen meta">
        {skill.providers
          .map((provider) => SHORT_LABEL[provider] ?? providerLabel(provider))
          .join(", ")}
      </span>
      <span className="ext-row__menu">
        <Button
          variant="ghost"
          size="sm"
          icon
          aria-label={`Where ${skill.name} is`}
          aria-expanded={open}
          aria-controls={placesId}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronRight className="ext-chevron" size={14} aria-hidden="true" />
        </Button>
      </span>
      {open ? (
        <ul className="ext-places" id={placesId}>
          {skill.places.map((place) => (
            <li key={place.path}>
              <span>{place.providers.map(providerLabel).join(", ")}</span>
              <span className="meta">{place.kind}</span>
              <span className="mono ext-path">{homePath(place.path)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
});

/** Skills that belong to the harness itself; Lazoo leaves them where they are. */
function ManagedGroup({ rows }: { rows: ComputerSkill[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="ext-group">
      <Button
        variant="ghost"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight className="ext-chevron" size={14} aria-hidden="true" />
        Managed by the harness ({rows.length})
      </Button>
      <div id={listId}>
        {open ? (
          <>
            <p className="meta">
              Built-in skills, skills synced from your account and skills inside
              a linked repository belong to where they come from, so they stay
              where they are.
            </p>
            <div
              className="ext-list"
              role="list"
              aria-label="Skills managed by the harness"
            >
              {rows.map((row) => (
                <ComputerRow key={row.name} skill={row} checked={false} />
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

// ---- bring into the library ----------------------------------------------------

function dateLabel(iso: string | null): string {
  const time = Date.parse(iso ?? "");
  return time
    ? new Date(time).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "unknown date";
}

function AdoptDialog({
  skills,
  list,
  blocked,
  onClose,
  onDone,
  onReload,
}: {
  skills: ComputerSkill[] | null;
  list: SkillListResult | null;
  blocked: boolean;
  onClose: () => void;
  onDone: () => void;
  onReload: () => void;
}) {
  const bridge = useBridge();
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{
    done: number;
    outcome: SkillOutcome | null;
    error: RpcFailure | null;
    /** Where the daemon set aside earlier versions, over every batch that went in. */
    kept: string[];
  } | null>(null);

  useEffect(() => {
    setKeep({});
    setRunning(false);
    setProgress(0);
    setResult(null);
  }, [skills]);

  const rows = skills ?? [];
  const folders = rows.reduce((sum, row) => sum + row.folders, 0);
  const differing = rows.filter((row) => row.differ);
  const items: SkillAdoptItem[] = rows.map((row) => {
    const copy =
      row.copies.find((entry) => entry.canonicalPath === keep[row.name]) ??
      newestCopy(row.copies);
    return {
      name: row.name,
      path: copy.canonicalPath,
      checksum: copy.checksum,
      seen: row.seen,
    };
  });

  async function run() {
    if (!list) return;
    setRunning(true);
    setResult(null);
    let revision = list.revision;
    let done = 0;
    let last: SkillOutcome | null = null;
    let error: RpcFailure | null = null;
    const kept = new Set<string>();
    for (let start = 0; start < items.length; start += ADOPT_BATCH) {
      const batch = items.slice(start, start + ADOPT_BATCH);
      const call = await attempt(() =>
        bridge.call<SkillMutationResult>("skill.adopt", {
          items: batch,
          expectedRevision: revision,
        }),
      );
      if (!call.ok) {
        error = isStale(call.error)
          ? { code: call.error.code, message: STALE_MESSAGE }
          : call.error;
        break;
      }
      last = call.value.outcome;
      for (const path of last.keptBackups ?? []) kept.add(path);
      if (last.status !== "applied") break;
      done += batch.length;
      revision = call.value.revision;
      setProgress(done);
    }
    setRunning(false);
    setResult({ done, outcome: last, error, kept: [...kept] });
    if (done === items.length) onDone();
    onReload();
  }

  const failed =
    result && (result.error || result.outcome?.status !== "applied");
  return (
    <Dialog
      open={Boolean(skills)}
      // Escape and the backdrop must not close it while a batch is in flight.
      onClose={() => {
        if (!running) onClose();
      }}
      title="Bring skills into the library"
      description="Lazoo keeps one copy of each skill in its library. Every folder that has the skill now becomes a link to that copy, so every harness keeps seeing it."
      width={620}
      footer={
        <>
          <span className="spacer" />
          {result ? (
            <Button variant="primary" onClick={onClose}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={running}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={running}
                disabled={blocked || !items.length}
                onClick={() => void run()}
              >
                {`Bring ${items.length} into library`}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="stack">
        {result ? null : (
          <p className="meta">
            {plural(rows.length, "skill")}.{" "}
            {folders === 1
              ? "1 folder becomes a link"
              : `${folders} folders become links`}
            .
          </p>
        )}
        {differing.length && !result ? (
          <>
            <p>
              {differing.length === 1
                ? "This skill has copies that differ."
                : `${differing.length} skills have copies that differ.`}{" "}
              Choose the copy to keep. The others are moved to a backup folder,
              not deleted.
            </p>
            {differing.map((row) => {
              const kept = items.find((item) => item.name === row.name)!.path;
              return (
                <fieldset
                  className="ext-fieldset"
                  role="radiogroup"
                  key={row.name}
                >
                  <legend>
                    Which copy of <span className="mono">{row.name}</span> to
                    keep
                  </legend>
                  {row.copies.map((copy) => (
                    <label className="check-row" key={copy.canonicalPath}>
                      <input
                        type="radio"
                        name={`keep-${row.name}`}
                        checked={copy.canonicalPath === kept}
                        onChange={() =>
                          setKeep((current) => ({
                            ...current,
                            [row.name]: copy.canonicalPath,
                          }))
                        }
                      />
                      <span>
                        <strong className="mono">
                          {homePath(copy.canonicalPath)}
                        </strong>
                        <span className="meta">
                          Changed {dateLabel(copy.modifiedAt)} ·{" "}
                          {copy.fileCount === null
                            ? "unknown files"
                            : plural(copy.fileCount, "file")}{" "}
                          ·{" "}
                          {copy.bytes === null
                            ? "unknown size"
                            : formatBytes(copy.bytes)}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              );
            })}
          </>
        ) : null}
        {running ? (
          <p className="meta" role="status">
            Bringing in {progress} of {items.length}. This can take a minute.
          </p>
        ) : null}
        {result ? (
          <>
            {!failed ? (
              <>
                <p role="status">
                  Brought {plural(result.done, "skill")} into the library.
                </p>
                <p className="meta">
                  Running sessions pick this up after they restart.
                </p>
              </>
            ) : result.done ? (
              <p role="status">
                {result.done} of {items.length} were brought in before it
                stopped.
              </p>
            ) : null}
            {failed && result.outcome ? (
              <OutcomeNote outcome={result.outcome} />
            ) : null}
            <ErrorLine error={result.error} />
            {result.kept.length ? (
              <>
                <p>
                  {result.kept.length === 1
                    ? "An earlier version of a skill was set aside, not deleted. It is in:"
                    : `${result.kept.length} earlier versions of skills were set aside, not deleted. They are in:`}
                </p>
                <ul className="ext-paths">
                  {result.kept.map((path) => (
                    <li key={path}>
                      <code>{cleanPath(path)}</code>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

function UnshareDialog({
  target,
  blocked,
  onClose,
  onConfirm,
}: {
  target: { skill: LibrarySkill; shared: SharedFolder } | null;
  blocked: boolean;
  onClose: () => void;
  onConfirm: (skill: LibrarySkill, link: SkillExposure) => void;
}) {
  return (
    <Dialog
      open={Boolean(target)}
      onClose={onClose}
      title={
        target ? `Remove ${target.skill.name} from the shared folder` : "Remove"
      }
      description="The skill stays in your library. It disappears from every harness that reads this folder."
      width={520}
      footer={
        <>
          <span className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={blocked}
            onClick={() =>
              target && onConfirm(target.skill, target.shared.exposure)
            }
          >
            Remove from shared folder
          </Button>
        </>
      }
    >
      {target ? (
        <div className="stack">
          <p>
            <code>{target.shared.folder}</code> is read by:
          </p>
          <ul className="ext-paths">
            {target.shared.providers.map((provider) => (
              <li key={provider}>{providerLabel(provider)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </Dialog>
  );
}

// ---- update and remove ---------------------------------------------------

function short(value: string | null | undefined, length: number): string {
  return value ? value.replace(/^sha256:/, "").slice(0, length) : "none";
}

function UpdateDialog({
  skill,
  list,
  blocked,
  onClose,
  onApplied,
  onReload,
}: {
  skill: LibrarySkill | null;
  list: SkillListResult | null;
  blocked: boolean;
  onClose: () => void;
  onApplied: (outcome: SkillOutcome) => void;
  onReload: () => void;
}) {
  const bridge = useBridge();
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [error, setError] = useState<RpcFailure | null>(null);
  const [applying, setApplying] = useState(false);
  const [attemptCount, setAttemptCount] = useState(0);
  const name = skill?.name ?? null;

  useEffect(() => {
    if (!name) return;
    let cancelled = false;
    setPreview(null);
    setError(null);
    void attempt(() =>
      bridge.call<SkillPreview>("skill.update.preview", { name }),
    ).then((result) => {
      if (cancelled) return;
      if (result.ok) setPreview(result.value);
      else setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, name, attemptCount]);

  const next = preview?.skills.find((entry) => entry.name === name) ?? null;
  const unchanged = Boolean(skill && next && next.checksum === skill.checksum);

  async function apply() {
    if (!skill || !preview || !next || !list) return;
    setApplying(true);
    const result = await attempt(() =>
      bridge.call<SkillMutationResult>("skill.update", {
        previewId: preview.previewId,
        names: [skill.name],
        providers: [],
        mode: modeFor(skill.name, list),
        replace: true,
        expectedRevision: preview.revision,
      }),
    );
    setApplying(false);
    if (result.ok) {
      onApplied(result.value.outcome);
      onClose();
    } else {
      if (isStale(result.error) || isExpired(result.error)) {
        onReload();
        setPreview(null);
      }
      setError(result.error);
    }
  }

  return (
    <Dialog
      open={Boolean(skill)}
      onClose={onClose}
      title={skill ? `Update ${skill.name}` : "Update skill"}
      description="Fetches the recorded source again and shows what would change."
      width={520}
      footer={
        <>
          <span className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {error && !preview ? (
            <Button onClick={() => setAttemptCount((value) => value + 1)}>
              Check again
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={applying}
              disabled={!next || unchanged || blocked}
              onClick={() => void apply()}
            >
              Update
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        {!preview && !error ? (
          <p className="meta" role="status">
            Fetching the source. A Git source can take up to a minute.
          </p>
        ) : null}
        <ErrorLine error={error} />
        {preview && skill && !next ? (
          <p className="meta">
            The source no longer contains <code>{skill.name}</code>.
          </p>
        ) : null}
        {preview && skill && next ? (
          <>
            <table className="ext-compare">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">Property</span>
                  </th>
                  <th scope="col">Installed</th>
                  <th scope="col">Available</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Revision</th>
                  <td className="mono">{short(skill.resolvedRevision, 7)}</td>
                  <td className="mono">{short(preview.resolvedRevision, 7)}</td>
                </tr>
                <tr>
                  <th scope="row">Checksum</th>
                  <td className="mono">{short(skill.checksum, 12)}</td>
                  <td className="mono">{short(next.checksum, 12)}</td>
                </tr>
                <tr>
                  <th scope="row">Files</th>
                  <td>{skill.fileCount}</td>
                  <td>{next.fileCount}</td>
                </tr>
                <tr>
                  <th scope="row">Size</th>
                  <td>{formatBytes(skill.bytes)}</td>
                  <td>{formatBytes(next.bytes)}</td>
                </tr>
              </tbody>
            </table>
            {unchanged ? (
              <p className="meta">Already up to date.</p>
            ) : (
              <p className="meta">
                Updating replaces Lazoo&apos;s copy and every link or copy of
                it. Running sessions pick it up after they restart.
              </p>
            )}
            {next.problems.map((problem) => (
              <p className="ext-error" key={problem}>
                {problem}
              </p>
            ))}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

function RemoveDialog({
  skill,
  list,
  blocked,
  onClose,
  onApplied,
  onFailure,
}: {
  skill: LibrarySkill | null;
  list: SkillListResult | null;
  blocked: boolean;
  onClose: () => void;
  onApplied: (outcome: SkillOutcome) => void;
  onFailure: (error: RpcFailure) => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const exposures = list?.exposures.filter((e) => e.name === skill?.name) ?? [];
  const libraryPath = exposures[0]?.libraryPath;

  async function remove() {
    if (!skill || !list) return;
    setBusy(true);
    const result = await attempt(() =>
      bridge.call<SkillMutationResult>("skill.remove", {
        name: skill.name,
        expectedRevision: list.revision,
      }),
    );
    setBusy(false);
    onClose();
    if (result.ok) onApplied(result.value.outcome);
    else onFailure(result.error);
  }

  return (
    <Dialog
      open={Boolean(skill)}
      onClose={onClose}
      title={skill ? `Remove ${skill.name}` : "Remove skill"}
      description={
        skill?.adopted
          ? "This skill came from this computer, and the library now holds its only copy."
          : "Skills you added yourself outside Lazoo are not touched."
      }
      width={520}
      footer={
        <>
          <span className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={blocked}
            onClick={() => void remove()}
          >
            Remove skill
          </Button>
        </>
      }
    >
      <div className="stack">
        <p>This deletes:</p>
        <ul className="ext-paths">
          <li>
            Lazoo&apos;s library copy
            {libraryPath ? (
              <>
                {" "}
                <code>{homePath(libraryPath)}</code>
              </>
            ) : null}
          </li>
          {exposures.map((exposure) => (
            <li key={exposure.path}>
              The {exposure.mode} in {providerLabel(exposure.target.provider)}{" "}
              <code>{homePath(exposure.path)}</code>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

// ---- add skills ------------------------------------------------------------

function AddSkillsDialog({
  open,
  list,
  blocked,
  onClose,
  onReload,
}: {
  open: boolean;
  list: SkillListResult | null;
  blocked: boolean;
  onClose: () => void;
  onReload: () => void;
}) {
  const bridge = useBridge();
  const [kind, setKind] = useState<SkillSourceKind>("github");
  const [source, setSource] = useState("");
  const [gitRef, setGitRef] = useState("");
  const [fetching, setFetching] = useState(false);
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState<Set<string>>(new Set());
  const [providers, setProviders] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<ExposureMode>("link");
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<RpcFailure | null>(null);
  const [result, setResult] = useState<SkillMutationResult | null>(null);
  const [installed, setInstalled] = useState(0);

  useEffect(() => {
    if (!open) return;
    setKind("github");
    setSource("");
    setGitRef("");
    setPreview(null);
    setSelected(new Set());
    setReplace(new Set());
    setProviders(new Set());
    setMode("link");
    setError(null);
    setResult(null);
    setFetching(false);
  }, [open]);

  const kindInfo = SOURCE_KINDS.find((entry) => entry.value === kind)!;
  const refKind = kind === "github" || kind === "git";
  const nativeProviders = EXTENSION_PROVIDERS.filter((provider) =>
    list?.targets.some(
      (target) =>
        target.target.provider === provider &&
        target.compatibility === "Native",
    ),
  );

  async function find(event: FormEvent) {
    event.preventDefault();
    const text = source.trim();
    if (!text) return;
    setFetching(true);
    setError(null);
    const result = await attempt(() =>
      bridge.call<SkillPreview>("skill.source.preview", {
        source: text,
        sourceKind: kind,
        ...(refKind && gitRef.trim() ? { gitRef: gitRef.trim() } : {}),
      }),
    );
    setFetching(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const found = result.value;
    setPreview(found);
    // A collection repository can hold dozens of skills: nothing is chosen for the user unless
    // the source has exactly one installable skill.
    const installableNames = found.skills
      .filter((skill) => installable(found, skill))
      .map((skill) => skill.name);
    setSelected(new Set(installableNames.length === 1 ? installableNames : []));
    setReplace(new Set());
  }

  function backToSource(message: RpcFailure | null) {
    setPreview(null);
    setSelected(new Set());
    setReplace(new Set());
    setError(message);
  }

  const blockers = useMemo(() => {
    if (!preview) return [];
    const found: { name: string; provider: string; path: string }[] = [];
    for (const name of selected) {
      for (const conflict of preview.conflicts) {
        if (
          conflict.name === name &&
          conflict.scope === "harness" &&
          conflict.managed !== true &&
          conflict.kind === "conflict" &&
          conflict.target &&
          providers.has(conflict.target.provider)
        )
          found.push({
            name,
            provider: conflict.target.provider,
            path: conflict.path ?? "",
          });
      }
    }
    return found;
  }, [preview, selected, providers]);

  const needsReplace = preview
    ? [...selected].filter(
        (name) =>
          preview.conflicts.some(
            (conflict) =>
              conflict.name === name &&
              conflict.scope === "library" &&
              conflict.kind === "conflict",
          ) && !replace.has(name),
      )
    : [];

  async function install() {
    if (!preview) return;
    const names = preview.skills
      .map((skill) => skill.name)
      .filter((name) => selected.has(name));
    setInstalling(true);
    setError(null);
    const outcome = await attempt(() =>
      bridge.call<SkillMutationResult>("skill.install", {
        previewId: preview.previewId,
        names,
        providers: EXTENSION_PROVIDERS.filter((provider) =>
          providers.has(provider),
        ),
        mode,
        replace: names.some((name) => replace.has(name)),
        expectedRevision: preview.revision,
      }),
    );
    setInstalling(false);
    if (outcome.ok) {
      setResult(outcome.value);
      setInstalled(names.length);
      onReload();
      return;
    }
    if (isStale(outcome.error)) {
      onReload();
      backToSource({
        code: outcome.error.code,
        message:
          "Skills changed while you were choosing. Find the skills again.",
      });
    } else if (isExpired(outcome.error)) {
      backToSource({
        code: outcome.error.code,
        message: "The preview expired. Find the skills again.",
      });
    } else {
      setError(outcome.error);
    }
  }

  const count = selected.size;
  const footer = result ? (
    <>
      <span className="spacer" />
      <Button variant="primary" onClick={onClose}>
        Done
      </Button>
    </>
  ) : preview ? (
    <>
      {preview ? (
        <span className="meta">
          Preview expires {untilTime(preview.expiresAt)}
        </span>
      ) : null}
      <span className="spacer" />
      <Button variant="ghost" onClick={() => backToSource(null)}>
        Back
      </Button>
      <Button
        variant="primary"
        loading={installing}
        disabled={
          !count || blocked || blockers.length > 0 || needsReplace.length > 0
        }
        onClick={() => void install()}
      >
        {`Install ${count} skill${count === 1 ? "" : "s"}`}
      </Button>
    </>
  ) : (
    <>
      <span className="spacer" />
      <Button variant="ghost" onClick={onClose}>
        Cancel
      </Button>
      <Button
        variant="primary"
        type="submit"
        form="add-skills-source"
        loading={fetching}
        disabled={!source.trim()}
      >
        Find skills
      </Button>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add skills"
      description={
        result
          ? undefined
          : preview
            ? "Choose what to install and where it should appear."
            : "Find skills in a source. Nothing is installed until you confirm."
      }
      width={620}
      footer={footer}
    >
      {result ? (
        <div className="stack">
          {result.outcome.status === "applied" ? (
            <p>
              Installed {installed} skill{installed === 1 ? "" : "s"}.
            </p>
          ) : null}
          <OutcomeNote outcome={result.outcome} />
        </div>
      ) : preview ? (
        <div className="stack">
          <p className="meta">
            From <span className="mono">{sourceLabel(preview.source)}</span>
            {preview.resolvedRevision ? (
              <>
                {" "}
                at{" "}
                <span className="mono">
                  {preview.resolvedRevision.slice(0, 7)}
                </span>
              </>
            ) : null}
          </p>
          <ErrorLine error={error} />
          <fieldset className="ext-fieldset">
            <legend>Skills found</legend>
            {preview.skills.filter((skill) => installable(preview, skill))
              .length > 1 ? (
              <div className="ext-select-all">
                <Button
                  variant="ghost"
                  onClick={() => {
                    const names = preview.skills
                      .filter((skill) => installable(preview, skill))
                      .map((skill) => skill.name);
                    const all = names.every((name) => selected.has(name));
                    setSelected(new Set(all ? [] : names));
                  }}
                >
                  {preview.skills
                    .filter((skill) => installable(preview, skill))
                    .every((skill) => selected.has(skill.name))
                    ? "Select none"
                    : "Select all"}
                </Button>
              </div>
            ) : null}
            {preview.skills.length ? (
              preview.skills.map((skill) => (
                <FoundSkill
                  key={skill.name}
                  skill={skill}
                  preview={preview}
                  checked={selected.has(skill.name)}
                  replace={replace.has(skill.name)}
                  providers={providers}
                  onCheck={(on) =>
                    setSelected((current) => toggled(current, skill.name, on))
                  }
                  onReplace={(on) => {
                    setReplace((current) => toggled(current, skill.name, on));
                    if (on)
                      setSelected((current) =>
                        toggled(current, skill.name, true),
                      );
                  }}
                />
              ))
            ) : (
              <p className="meta">This source has no skills.</p>
            )}
          </fieldset>
          <fieldset className="ext-fieldset">
            <legend>Show them in</legend>
            {nativeProviders.map((provider) => {
              const limits =
                list?.targets
                  .filter((target) => target.target.provider === provider)
                  .flatMap((target) => target.limitations) ?? [];
              return (
                <label className="check-row" key={provider}>
                  <input
                    type="checkbox"
                    checked={providers.has(provider)}
                    onChange={(event) =>
                      setProviders((current) =>
                        toggled(current, provider, event.target.checked),
                      )
                    }
                  />
                  <span>
                    <strong>{providerLabel(provider)}</strong>
                    {providers.has(provider)
                      ? [...new Set(limits)].map((limit) => (
                          <span className="meta" key={limit}>
                            {provider === "antigravity"
                              ? `Unverified: ${limit}.`
                              : `${limit}.`}
                          </span>
                        ))
                      : null}
                  </span>
                </label>
              );
            })}
            {!providers.size ? (
              <p className="meta">
                With no harness chosen, the skills are added to the library
                only.
              </p>
            ) : null}
          </fieldset>
          <div className="ext-mode">
            <Segmented
              label="Install mode"
              name="skill-mode"
              value={mode}
              onChange={setMode}
              options={[
                { value: "link", label: "Link (recommended)" },
                { value: "copy", label: "Copy" },
              ]}
            />
            <p className="meta">
              {mode === "link"
                ? "Every harness points at the one copy Lazoo keeps, so updates reach all of them."
                : "Each harness gets its own copy. Later updates replace each copy separately."}
            </p>
          </div>
          {blockers.map((blocker) => (
            <p
              className="ext-error"
              key={`${blocker.name}:${blocker.provider}`}
            >
              A different {blocker.name} is already visible to{" "}
              {providerLabel(blocker.provider)}
              {blocker.path ? (
                <>
                  {" "}
                  at <code>{homePath(blocker.path)}</code>
                </>
              ) : null}
              . It blocks the install. Remove it or clear{" "}
              {providerLabel(blocker.provider)}.
            </p>
          ))}
          {needsReplace.length ? (
            <p className="meta">
              Tick Replace for {needsReplace.join(", ")} to overwrite the
              library copy.
            </p>
          ) : null}
        </div>
      ) : (
        <form
          id="add-skills-source"
          className="stack"
          onSubmit={(event) => void find(event)}
        >
          <Segmented
            label="Source type"
            name="skill-source-kind"
            value={kind}
            onChange={setKind}
            options={SOURCE_KINDS.map(({ value, label }) => ({
              value,
              label,
            }))}
          />
          {kind === "local" ? (
            <FolderField
              id="skill-source"
              label="Source"
              title="Choose a skill folder"
              placeholder={kindInfo.placeholder}
              value={source}
              onChange={setSource}
              autoFocus
            />
          ) : (
            <Field label="Source" htmlFor="skill-source">
              <input
                id="skill-source"
                className="input mono-input"
                data-autofocus
                spellCheck={false}
                placeholder={kindInfo.placeholder}
                value={source}
                onChange={(event) => setSource(event.target.value)}
              />
            </Field>
          )}
          {refKind ? (
            <Field
              label="Branch, tag or commit"
              htmlFor="skill-ref"
              hint="Optional. Leave empty for the default branch."
            >
              <input
                id="skill-ref"
                className="input mono-input"
                spellCheck={false}
                value={gitRef}
                onChange={(event) => setGitRef(event.target.value)}
              />
            </Field>
          ) : null}
          {fetching ? (
            <p className="meta" role="status">
              Fetching and checking the source. A Git source can take up to a
              minute.
            </p>
          ) : null}
          <ErrorLine error={error} />
        </form>
      )}
    </Dialog>
  );
}

function toggled(current: Set<string>, value: string, on: boolean) {
  const next = new Set(current);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}

/** A skill the install can take as it is: valid and not yet in the library. */
function installable(preview: SkillPreview, skill: SkillInfo): boolean {
  if (skill.problems.length) return false;
  return !preview.conflicts.some(
    (conflict) => conflict.name === skill.name && conflict.scope === "library",
  );
}

function FoundSkill({
  skill,
  preview,
  checked,
  replace,
  providers,
  onCheck,
  onReplace,
}: {
  skill: SkillInfo;
  preview: SkillPreview;
  checked: boolean;
  replace: boolean;
  providers: Set<string>;
  onCheck: (on: boolean) => void;
  onReplace: (on: boolean) => void;
}) {
  const conflicts = preview.conflicts.filter(
    (conflict) => conflict.name === skill.name,
  );
  const library = conflicts.find((conflict) => conflict.scope === "library");
  const identical = library?.kind === "duplicate";
  const differs = library?.kind === "conflict";
  const invalid = skill.problems.length > 0;
  const harness = conflicts.filter(
    (conflict) => conflict.scope === "harness" && conflict.target,
  );
  return (
    <div className="ext-found" data-disabled={invalid || identical}>
      <label className="check-row">
        <input
          type="checkbox"
          checked={checked}
          disabled={invalid || identical}
          onChange={(event) => onCheck(event.target.checked)}
        />
        <span>
          <strong className="mono">{skill.name}</strong>
          <span className="meta ext-clamp" title={skill.description}>
            {skill.description}
          </span>
          <span className="meta">
            {skill.fileCount} file{skill.fileCount === 1 ? "" : "s"} ·{" "}
            {formatBytes(skill.bytes)}
          </span>
        </span>
      </label>
      {skill.problems.map((problem) => (
        <p className="ext-error ext-found__line" key={problem}>
          {problem}
        </p>
      ))}
      {identical ? (
        <p className="meta ext-found__line">
          Already in your library and identical. Skipped.
        </p>
      ) : null}
      {differs && library?.replaceAllowed ? (
        <label className="check-row ext-found__line">
          <input
            type="checkbox"
            checked={replace}
            onChange={(event) => onReplace(event.target.checked)}
          />
          <span>
            <strong>Replace</strong>
            <span className="meta">
              A different version is in your library. Replacing overwrites it.
            </span>
          </span>
        </label>
      ) : null}
      {harness.map((conflict) => {
        const provider = conflict.target!.provider;
        const label = providerLabel(provider);
        if (conflict.managed)
          return (
            <p
              className="meta ext-found__line"
              key={`${provider}:${conflict.path}`}
            >
              Lazoo already manages this for {label}; it is updated in place.
            </p>
          );
        return (
          <p
            className={
              conflict.kind === "conflict" && providers.has(provider)
                ? "ext-error ext-found__line"
                : "meta ext-found__line"
            }
            key={`${provider}:${conflict.path}`}
          >
            {conflict.kind === "conflict"
              ? `A different copy is already visible to ${label} and not managed by Lazoo.`
              : `An identical copy is already visible to ${label}.`}
          </p>
        );
      })}
    </div>
  );
}
