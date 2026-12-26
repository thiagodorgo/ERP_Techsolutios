import { env } from "../../../config/env.js";
import { getRedisClient } from "../../../infra/redis/redis.client.js";
import { AmazonLocationClient } from "../../../integrations/amazon-location/index.js";
import { consumeDailyCap, type RedisCommands } from "../../geo-routing/geo-routing.service.js";
import type { Geocoder } from "./geocoder.js";
import { AmazonLocationGeocoder } from "./amazon-location-geocoder.js";
import { NoopGeocoder } from "./noop-geocoder.js";

export function buildGeocodeCapConsumer(redis: RedisCommands, tenantCap: number, globalCap: number, now: () => Date = () => new Date()) {
  return async (tenantId: string): Promise<boolean> => {
    const date = now();
    return await consumeDailyCap(redis, tenantId, "geocode", tenantCap, date)
      && await consumeDailyCap(redis, "global", "geocode", globalCap, date);
  };
}

export function createDefaultGeocoder(): Geocoder {
  if (!env.GEOCODING_ENABLED) return new NoopGeocoder();
  return new AmazonLocationGeocoder({
    client: new AmazonLocationClient({ region: env.AWS_LOCATION_REGION, serverKey: env.AWS_LOCATION_SERVER_KEY }),
    consumeCap: buildGeocodeCapConsumer(getRedisClient(), env.AWS_LOCATION_CAP_GEOCODE_PER_TENANT_DAY, env.AWS_LOCATION_CAP_GEOCODE_GLOBAL_DAY),
  });
}
