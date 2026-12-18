// What the Accounts page and the add-account dialog share.

import type {
  ProviderAccountPolicy,
  ProviderAccountRecord,
  ProviderAccountsSnapshot,
  UsageWindow,
} from "./protocol";

export const ACCOUNT_PROVIDERS = [
  "codex",
  "claude-code",
  "github-copilot",
  "opencode",
  "antigravity",
];

export function policyFor(
  snapshot: ProviderAccountsSnapshot | null,
  provider: string,
): ProviderAccountPolicy {
  return (
    snapshot?.policies.find((policy) => policy.provider === provider) ?? {
      provider,
      mode: "inherited",
      accountId: null,
      revision: 0,
      order: [],
    }
  );
}

/** Accounts in routing order: the policy order first, then by creation. */
export function orderedAccounts(
  accounts: ProviderAccountRecord[],
  policy: ProviderAccountPolicy,
): ProviderAccountRecord[] {
  const rank = new Map((policy.order ?? []).map((id, index) => [id, index]));
  return [...accounts].sort((a, b) => {
    const ra = rank.get(a.spec.id) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.spec.id) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return (a.createdAt ?? a.updatedAt).localeCompare(
      b.createdAt ?? b.updatedAt,
    );
  });
}

export function windowLabel(window: UsageWindow): string {
  const minutes = window.windowMinutes;
  if (window.kind === "five-hour" || minutes === 300) return "5h";
  if (window.kind === "weekly" || minutes === 10080) return "Week";
  if (window.kind === "requests") return "Requests";
  if (window.kind === "tokens") return "Tokens";
  if (minutes && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes && minutes % 60 === 0) return `${minutes / 60}h`;
  return window.kind;
}

export function windowPercent(window: UsageWindow): number | null {
  if (window.usedPercent !== null) return window.usedPercent;
  if (window.limit && window.remaining !== null)
    return Math.max(0, 100 - (window.remaining / window.limit) * 100);
  return null;
}

/** Plan names as people know them; harnesses report some as bare identifiers. */
export function planLabel(plan: string | null | undefined): string | null {
  if (!plan) return null;
  if (plan === "prolite") return "Pro Lite";
  return /^[a-z]/.test(plan)
    ? (plan[0]!.toUpperCase() + plan.slice(1)).replaceAll("_", " ")
    : plan;
}

/** A mutation's reply, checked before its revision is trusted. */
export function isAccountRecord(
  value: unknown,
): value is ProviderAccountRecord {
  const record = value as ProviderAccountRecord | null;
  return Boolean(record?.spec?.id) && typeof record?.revision === "number";
}
