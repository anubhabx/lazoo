// `provider.describe` results for tests. Example addresses only.

import type {
  ProviderDescription,
  ProviderIdentity,
  ProviderModel,
} from "../lib/protocol";

export function model(
  id: string,
  name: string,
  extra: Partial<ProviderModel> = {},
): ProviderModel {
  return {
    id,
    name,
    description: null,
    group: null,
    efforts: [],
    defaultEffort: null,
    isDefault: false,
    older: false,
    ...extra,
  };
}

export const CODEX_MODELS: ProviderModel[] = [
  model("gpt-6.3-astra", "GPT-6.3 Astra", {
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
    isDefault: true,
  }),
  model("gpt-6.2-sol", "GPT-6.2 Sol", {
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  }),
  model("gpt-6.1-terra", "GPT-6.1 Terra", {
    efforts: ["low", "medium"],
    older: true,
  }),
];

export function described(
  overrides: Partial<Omit<ProviderDescription, "identity">> & {
    identity?: Partial<ProviderIdentity>;
  } = {},
): ProviderDescription {
  const { identity, ...rest } = overrides;
  return {
    version: 1,
    provider: "codex",
    accountId: null,
    observedAt: "2026-12-17T10:00:00Z",
    models: CODEX_MODELS,
    modelsDetail: null,
    windows: [],
    ...rest,
    identity: {
      state: "signed-in",
      method: "subscription",
      email: "you@example.com",
      organization: null,
      plan: "Pro",
      detail: null,
      ...identity,
    },
  };
}
