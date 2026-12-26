import { buildGeocodeQueryString, GeocoderUnavailableError, type Geocoder, type GeocodeQuery, type GeocodeResult } from "./geocoder.js";

// Medição da fatia 0: acertos 1.0 e falsos positivos 0.71–0.72.
export const GEOCODE_MIN_MATCH_SCORE = 0.9;
type Client = { geocode(input: unknown): Promise<unknown> };
type Options = {
  client: Client;
  consumeCap?: (tenantId: string) => Promise<boolean>;
  timeoutMs?: number;
  minIntervalMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
};

export class AmazonLocationGeocoder implements Geocoder {
  private readonly cache = new Map<string, GeocodeResult | null>();
  private readonly inflight = new Map<string, Promise<GeocodeResult | null>>();
  private chain: Promise<unknown> = Promise.resolve();
  private lastCallAt: number | undefined;

  constructor(private readonly options: Options) {}
  isEnabled(): boolean { return true; }

  async geocode(query: GeocodeQuery, tenantId?: string): Promise<GeocodeResult | null> {
    const text = buildGeocodeQueryString(query);
    if (!text) return null;
    if (this.options.consumeCap && !tenantId) throw new GeocoderUnavailableError();
    // Dados e requisições em andamento não são compartilhados entre organizações.
    const key = JSON.stringify([tenantId ?? null, text.toLowerCase()]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const task = this.chain.then(async () => {
      const now = this.options.now ?? Date.now;
      const waitMs = this.lastCallAt === undefined ? 0 : (this.options.minIntervalMs ?? 1100) - (now() - this.lastCallAt);
      if (waitMs > 0) await (this.options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(waitMs);
      try {
        return await this.fetchOnce(text, tenantId);
      } finally {
        this.lastCallAt = now();
      }
    }).then((result) => {
      // Limite de memória, sem usar coordenadas de outra organização.
      if (this.cache.size >= 1000) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, result);
      return result;
    }).finally(() => this.inflight.delete(key));
    this.chain = task.then(() => undefined, () => undefined);
    this.inflight.set(key, task);
    return task;
  }

  private async fetchOnce(text: string, tenantId?: string): Promise<GeocodeResult | null> {
    if (this.options.consumeCap) {
      try {
        if (!tenantId || !(await this.options.consumeCap(tenantId))) throw new GeocoderUnavailableError();
      } catch { throw new GeocoderUnavailableError(); }
    }
    let data: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      data = await Promise.race([
        this.options.client.geocode({ QueryText: text, IntendedUse: "Storage", Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR", MaxResults: 1 }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new GeocoderUnavailableError()), this.options.timeoutMs ?? 3100); }),
      ]);
    } catch { throw new GeocoderUnavailableError(); }
    finally { if (timer) clearTimeout(timer); }
    const item = (data as { ResultItems?: Array<{ Address?: { Country?: { Code3?: string } }; Position?: number[]; MatchScores?: { Overall?: number } }> })?.ResultItems?.[0];
    const country = item?.Address?.Country?.Code3;
    if (country !== undefined && country !== "BRA") return null;
    const score = item?.MatchScores?.Overall;
    const [longitude, latitude] = Array.isArray(item?.Position) ? item.Position : [];
    if (typeof score !== "number" || !Number.isFinite(score) || score < GEOCODE_MIN_MATCH_SCORE || typeof longitude !== "number" || typeof latitude !== "number" || !Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90 || (latitude === 0 && longitude === 0)) return null;
    return { longitude, latitude, source: "amazon-location" };
  }
}
