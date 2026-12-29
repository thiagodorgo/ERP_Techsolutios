import { env } from "../../config/env.js";
import { getRedisClient } from "../../infra/redis/redis.client.js";
import { AmazonLocationClient } from "../../integrations/amazon-location/index.js";
import { capForActiveYards } from "../geo-routing/active-yard-cap.js";
import { consumeDailyCap, type RedisCommands } from "../geo-routing/geo-routing.service.js";
import type { YardRepository } from "../yard/yard.repository.js";

// B-APP-AUTORIDADE-MAPA — o endereço de onde o celular da autoridade está. Consulta paga: nasce desligada e com teto
// zero. A posição entra, vai ao provedor e sai como texto: não é gravada aqui e não vai a log nem a auditoria.

export type Position = { readonly latitude: number; readonly longitude: number };

export type AuthorityAddressResult = {
  readonly address: string | null;
  readonly reason?: "disabled" | "daily_cap" | "unavailable";
};

type Options = {
  readonly enabled: boolean;
  readonly client: { reverseGeocode(payload: unknown): Promise<unknown> };
  readonly consumeCap: (tenantId: string) => Promise<boolean>;
};

/** Exatamente `latitude` e `longitude`, números dentro da faixa; qualquer outra coisa é recusada. */
export function parsePosition(input: unknown): Position | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const { latitude, longitude, ...rest } = input as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return undefined;
  const within = (value: unknown, limit: number): value is number =>
    typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
  return within(latitude, 90) && within(longitude, 180) ? { latitude, longitude } : undefined;
}

export class AuthorityAddressService {
  constructor(private readonly options: Options) {}

  async lookup(tenantId: string, position: Position): Promise<AuthorityAddressResult> {
    if (!this.options.enabled) return { address: null, reason: "disabled" };
    try {
      if (!(await this.options.consumeCap(tenantId))) return { address: null, reason: "daily_cap" };
      const result = await this.options.client.reverseGeocode({
        QueryPosition: [position.longitude, position.latitude],
        Language: "pt-BR",
        MaxResults: 1,
        // O endereço vai dentro do pedido gravado: os termos do provedor exigem declarar a guarda.
        IntendedUse: "Storage",
      });
      const address = addressText(result);
      return address ? { address } : { address: null, reason: "unavailable" };
    } catch {
      return { address: null, reason: "unavailable" };
    }
  }
}

function addressText(value: unknown): string | undefined {
  const items = (value as { ResultItems?: unknown } | null)?.ResultItems;
  const first = Array.isArray(items) ? (items[0] as { Title?: unknown; Address?: Record<string, unknown> } | undefined) : undefined;
  const address = first?.Address ?? {};
  const text = (part: unknown) => (typeof part === "string" ? part.trim() : "");
  const parts = text(address.Street)
    ? [address.Street, address.AddressNumber, address.District, address.Locality].map(text)
    : [text(address.Label) || text(first?.Title)];
  return parts.filter(Boolean).join(", ").slice(0, 300) || undefined;
}

export function buildReverseGeocodeCapConsumer(
  redis: RedisCommands,
  perYardCap: number,
  globalCap: number,
  now: () => Date,
  yards: Pick<YardRepository, "listYards">,
) {
  return async (tenantId: string): Promise<boolean> => {
    const tenantCap = await capForActiveYards(yards, tenantId, perYardCap);
    if (tenantCap <= 0) return false;
    const date = now();
    return (
      (await consumeDailyCap(redis, tenantId, "reverse_geocode", tenantCap, date)) &&
      (await consumeDailyCap(redis, "global", "reverse_geocode", globalCap, date))
    );
  };
}

export function createDefaultAuthorityAddressService(): AuthorityAddressService {
  return new AuthorityAddressService({
    enabled: env.AWS_LOCATION_REVERSE_GEOCODE_ENABLED && Boolean(env.AWS_LOCATION_SERVER_KEY),
    client: {
      reverseGeocode: (payload) =>
        new AmazonLocationClient({ region: env.AWS_LOCATION_REGION, serverKey: env.AWS_LOCATION_SERVER_KEY }).reverseGeocode(payload),
    },
    consumeCap: async (tenantId) => {
      const yards =
        env.CORE_SAAS_PERSISTENCE === "prisma"
          ? await (await import("../yard/yard-prisma.repository.js")).createPrismaYardRepository()
          : (await import("../yard/yard.service.js")).getMemoryYardRepositoryForTests();
      return buildReverseGeocodeCapConsumer(
        getRedisClient(),
        env.AWS_LOCATION_CAP_REVERSE_GEOCODE_PER_TENANT_DAY,
        env.AWS_LOCATION_CAP_REVERSE_GEOCODE_GLOBAL_DAY,
        () => new Date(),
        yards,
      )(tenantId);
    },
  });
}
