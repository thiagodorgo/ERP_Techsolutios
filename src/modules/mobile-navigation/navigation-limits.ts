import { deriveBusinessDate, endOfBusinessDay } from "../../config/business-time.js";
import type { RedisClient } from "../../infra/redis/redis.client.js";
import type { NavigationConfig } from "./navigation-settings.js";

// Uma reserva atômica: teto da organização, teto global e intervalo da OS. Não guarda localização.
export const NAVIGATION_ALLOWANCE_SCRIPT = `
if redis.call('EXISTS',KEYS[3])==1 then return 0 end
local tenant=tonumber(redis.call('GET',KEYS[1]) or '0')
local global=tonumber(redis.call('GET',KEYS[2]) or '0')
if tenant>=tonumber(ARGV[1]) or global>=tonumber(ARGV[2]) then return 0 end
local a=redis.call('INCR',KEYS[1]); if a==1 then redis.call('EXPIRE',KEYS[1],ARGV[3]) end
local b=redis.call('INCR',KEYS[2]); if b==1 then redis.call('EXPIRE',KEYS[2],ARGV[3]) end
redis.call('SET',KEYS[3],'1','EX',ARGV[4])
return 1`;
export async function consumeNavigationAllowance(
  redis: Pick<RedisClient, "command">, tenantId: string, userId: string, workOrderId: string,
  limits: Pick<NavigationConfig, "dailyTenantCap" | "dailyGlobalCap" | "minIntervalSeconds">, now = new Date(),
): Promise<boolean> {
  if (![limits.dailyTenantCap, limits.dailyGlobalCap, limits.minIntervalSeconds].every(value => Number.isSafeInteger(value) && value > 0)) return false;
  const date = deriveBusinessDate(now);
  const ttl = Math.max(1, Math.ceil((endOfBusinessDay(now).getTime() + 1 - now.getTime()) / 1000));
  try {
    const result = await redis.command("EVAL", NAVIGATION_ALLOWANCE_SCRIPT, "3",
      `mobile-navigation:daily:${date}:${tenantId}`, `mobile-navigation:daily:${date}:global`,
      `mobile-navigation:interval:${tenantId}:${userId}:${workOrderId}`,
      String(limits.dailyTenantCap), String(limits.dailyGlobalCap), String(ttl), String(limits.minIntervalSeconds));
    return result === 1 || result === "1";
  } catch { return false; }
}
