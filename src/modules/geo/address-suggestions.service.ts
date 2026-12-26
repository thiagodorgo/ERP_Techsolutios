import { env } from "../../config/env.js";
import { getRedisClient } from "../../infra/redis/redis.client.js";
import { AmazonLocationClient } from "../../integrations/amazon-location/index.js";
import { consumeDailyCap } from "../geo-routing/geo-routing.service.js";

type Options = {
  enabled: boolean;
  client: { autocomplete(input: unknown): Promise<unknown> };
  consumeCap(tenantId: string): Promise<boolean>;
};
export class AddressSuggestionsService {
  constructor(private readonly options: Options) {}
  async suggest(tenantId: string, query: string): Promise<{ suggestions: string[]; reason?: "disabled" | "daily_cap" | "unavailable" }> {
    if (!this.options.enabled) return { suggestions: [], reason: "disabled" };
    try {
      if (!await this.options.consumeCap(tenantId)) return { suggestions: [], reason: "daily_cap" };
      const result = await this.options.client.autocomplete({ QueryText: query, Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR" });
      const items = (result as { ResultItems?: unknown })?.ResultItems;
      if (!Array.isArray(items)) return { suggestions: [], reason: "unavailable" };
      return { suggestions: items.flatMap((item: unknown) => {
        const title = (item as { Title?: unknown } | null)?.Title;
        return typeof title === "string" && title.length > 0 ? [title] : [];
      }) };
    } catch { return { suggestions: [], reason: "unavailable" }; }
  }
}
export function createDefaultAddressSuggestionsService(): AddressSuggestionsService {
  return new AddressSuggestionsService({
    enabled: env.AWS_LOCATION_AUTOCOMPLETE_ENABLED && Boolean(env.AWS_LOCATION_SERVER_KEY),
    client: new AmazonLocationClient({ region: env.AWS_LOCATION_REGION, serverKey: env.AWS_LOCATION_SERVER_KEY }),
    consumeCap: async (tenantId) => {
      const redis = getRedisClient();
      const now = new Date();
      return await consumeDailyCap(redis, tenantId, "autocomplete", env.AWS_LOCATION_CAP_AUTOCOMPLETE_PER_TENANT_DAY, now)
        && await consumeDailyCap(redis, "global", "autocomplete", env.AWS_LOCATION_CAP_AUTOCOMPLETE_GLOBAL_DAY, now);
    },
  });
}
