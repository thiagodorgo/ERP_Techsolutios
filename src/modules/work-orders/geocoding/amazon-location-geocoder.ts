import { buildGeocodeQueryString, GeocoderUnavailableError, type Geocoder, type GeocodeQuery, type GeocodeResult } from "./geocoder.js";

export const GEOCODE_MIN_MATCH_SCORE = 0.9;
type Client = { geocode(input: unknown): Promise<unknown> };
export class AmazonLocationGeocoder implements Geocoder {
  constructor(private readonly options: { client: Client; consumeCap?: (tenantId: string) => Promise<boolean>; timeoutMs?: number }) {}
  isEnabled(): boolean { return true; }
  async geocode(query: GeocodeQuery, tenantId?: string): Promise<GeocodeResult | null> {
    const text = buildGeocodeQueryString(query);
    if (!text) return null;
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
    const item = (data as { ResultItems?: Array<{ Position?: number[]; MatchScores?: { Overall?: number } }> })?.ResultItems?.[0];
    const score = item?.MatchScores?.Overall;
    const [longitude, latitude] = item?.Position ?? [];
    if (typeof score !== "number" || !Number.isFinite(score) || score < GEOCODE_MIN_MATCH_SCORE || typeof longitude !== "number" || typeof latitude !== "number" || !Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90 || (latitude === 0 && longitude === 0)) return null;
    return { longitude, latitude, source: "amazon-location" };
  }
}
