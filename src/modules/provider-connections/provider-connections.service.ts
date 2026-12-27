import { randomUUID } from "node:crypto";
import { providerCatalog } from "./provider-connections.catalog.js";
import { containsLikelyProviderKey } from "./provider-key-text.js";
import type { ProviderConnection, ProviderConnectionRepository } from "./provider-connections.repository.js";

type Input = { kind: string; provider: string; environment: string; label: string };
function invalid(code: string): never {
  throw Object.assign(new Error(code), { code, status: 422 });
}
export class ProviderConnectionService {
  constructor(private readonly repository: Pick<ProviderConnectionRepository, "create">) {}
  async create(tenantId: string, input: Input): Promise<ProviderConnection> {
    if (!input || typeof input !== "object" || Object.keys(input).some(key => !["provider", "kind", "label", "environment"].includes(key))) {
      return invalid("invalid_input");
    }
    if (typeof input.provider !== "string" || !Object.hasOwn(providerCatalog, input.provider)) return invalid("invalid_provider");
    const provider = providerCatalog[input.provider as keyof typeof providerCatalog];
    if (provider.kind !== input.kind) return invalid("provider_kind_mismatch");
    if (typeof input.label !== "string" || !input.label.trim() || input.label.length > 80
      || containsLikelyProviderKey(input.label)) return invalid("invalid_label");
    if (input.environment !== "sandbox" && input.environment !== "production") return invalid("invalid_environment");
    const row: ProviderConnection = { id: randomUUID(), tenantId, kind: provider.kind, provider: input.provider, environment: input.environment, label: input.label.trim(), status: "draft" };
    await this.repository.create(row);
    return row;
  }
}
