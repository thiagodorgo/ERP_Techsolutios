import { env } from "../../config/env.js";
import { getRedisClient } from "../../infra/redis/redis.client.js";
import { AmazonLocationClient } from "../../integrations/amazon-location/index.js";
import { consumeDailyCap, type RedisCommands } from "../geo-routing/geo-routing.service.js";
import type { YardRepository } from "../yard/yard.repository.js";

export const AUTOCOMPLETE_MIN_CHARS = 4;
export const ADDRESS_SUGGESTION_PERMISSIONS = ["geographic:read"] as const;
type Suggestion = { suggestionId: string; label: string };
type Options = {
  enabled: boolean;
  client: { autocomplete(input: unknown): Promise<unknown> };
  consumeCap(tenantId: string): Promise<boolean>;
};
export class AddressSuggestionsService {
  constructor(private readonly options: Options) {}
  async suggest(tenantId: string, query: string): Promise<{ suggestions: Suggestion[]; reason?: "disabled" | "daily_cap" | "unavailable" }> {
    if (!this.options.enabled) return { suggestions: [], reason: "disabled" };
    try {
      if (!await this.options.consumeCap(tenantId)) return { suggestions: [], reason: "daily_cap" };
      const result = await this.options.client.autocomplete({ QueryText: query, Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR", MaxResults: 5 });
      const items = (result as { ResultItems?: unknown })?.ResultItems;
      if (!Array.isArray(items)) return { suggestions: [], reason: "unavailable" };
      return { suggestions: items.flatMap((item: unknown) => {
        const entry = item as { Title?: unknown; PlaceId?: unknown } | null;
        return typeof entry?.Title === "string" && entry.Title.length > 0 && typeof entry.PlaceId === "string" && entry.PlaceId.length > 0
          ? [{ suggestionId: entry.PlaceId, label: entry.Title }] : [];
      }).slice(0, 5) };
    } catch { return { suggestions: [], reason: "unavailable" }; }
  }
}
export function buildAutocompleteCapConsumer(redis: RedisCommands, perYardCap: number, globalCap: number, now: () => Date, yards: Pick<YardRepository, "listYards">) {
  return async (tenantId: string): Promise<boolean> => {
    const { total } = await yards.listYards({ tenantId, active: true, limit: 1, offset: 0 });
    const tenantCap = perYardCap * total;
    if (!Number.isSafeInteger(tenantCap) || tenantCap <= 0) return false;
    const date = now();
    return await consumeDailyCap(redis, tenantId, "autocomplete", tenantCap, date)
      && await consumeDailyCap(redis, "global", "autocomplete", globalCap, date);
  };
}
export function createDefaultAddressSuggestionsService(): AddressSuggestionsService {
  return new AddressSuggestionsService({
    enabled: env.AWS_LOCATION_AUTOCOMPLETE_ENABLED && Boolean(env.AWS_LOCATION_SERVER_KEY),
    client: new AmazonLocationClient({ region: env.AWS_LOCATION_REGION, serverKey: env.AWS_LOCATION_SERVER_KEY }),
    consumeCap: async (tenantId) => {
      const yards = env.CORE_SAAS_PERSISTENCE === "prisma"
        ? await (await import("../yard/yard-prisma.repository.js")).createPrismaYardRepository()
        : (await import("../yard/yard.service.js")).getMemoryYardRepositoryForTests();
      return buildAutocompleteCapConsumer(getRedisClient(), env.AWS_LOCATION_CAP_AUTOCOMPLETE_PER_TENANT_DAY, env.AWS_LOCATION_CAP_AUTOCOMPLETE_GLOBAL_DAY, () => new Date(), yards)(tenantId);
    },
  });
}
