import { deriveBusinessDate, endOfBusinessDay } from "../../config/business-time.js";
import type { RedisClient } from "../../infra/redis/redis.client.js";
import type { NavigationConfig } from "./navigation-settings.js";

/** Só `granted` autoriza chamar o fornecedor. `daily_cap` vale até a virada do dia; os outros dois são temporários. */
export type NavigationAllowance = "granted" | "daily_cap" | "interval" | "unavailable";

// Uma reserva atômica: teto da organização, teto global e intervalo da OS. Não guarda localização.
// Respostas: 1 reservado, 0 teto do dia, 2 cedo demais. O teto é conferido antes para o motivo definitivo prevalecer.
export const NAVIGATION_ALLOWANCE_SCRIPT = `
local tenant=tonumber(redis.call('GET',KEYS[1]) or '0')
local global=tonumber(redis.call('GET',KEYS[2]) or '0')
if tenant>=tonumber(ARGV[1]) or global>=tonumber(ARGV[2]) then return 0 end
if redis.call('EXISTS',KEYS[3])==1 then return 2 end
local a=redis.call('INCR',KEYS[1]); if a==1 then redis.call('EXPIRE',KEYS[1],ARGV[3]) end
local b=redis.call('INCR',KEYS[2]); if b==1 then redis.call('EXPIRE',KEYS[2],ARGV[3]) end
redis.call('SET',KEYS[3],'1','EX',ARGV[4])
return 1`;
export async function consumeNavigationAllowance(
  redis: Pick<RedisClient, "command">, tenantId: string, userId: string, workOrderId: string,
  limits: Pick<NavigationConfig, "dailyTenantCap" | "dailyGlobalCap" | "minIntervalSeconds">, now = new Date(),
): Promise<NavigationAllowance> {
  if (![limits.dailyTenantCap, limits.dailyGlobalCap, limits.minIntervalSeconds].every(value => Number.isSafeInteger(value) && value > 0)) return "daily_cap";
  const date = deriveBusinessDate(now);
  const ttl = Math.max(1, Math.ceil((endOfBusinessDay(now).getTime() + 1 - now.getTime()) / 1000));
  try {
    const result = await redis.command("EVAL", NAVIGATION_ALLOWANCE_SCRIPT, "3",
      `mobile-navigation:daily:${date}:${tenantId}`, `mobile-navigation:daily:${date}:global`,
      `mobile-navigation:interval:${tenantId}:${userId}:${workOrderId}`,
      String(limits.dailyTenantCap), String(limits.dailyGlobalCap), String(ttl), String(limits.minIntervalSeconds));
    switch (String(result)) {
      case "1": return "granted";
      case "0": return "daily_cap";
      case "2": return "interval";
      default: return "unavailable";
    }
  } catch { return "unavailable"; }
}
