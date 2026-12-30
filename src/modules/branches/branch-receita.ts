import { randomUUID } from "node:crypto";
import { withTenantRls } from "../../database/rls.js";
import type { BranchActorContext } from "./branch.types.js";
import { isValidCnpj } from "./branch.validators.js";
import { SerproCnpjProvider, type SerproCnpjProviderOptions } from "./branch-receita.provider.js";
import type { ReceitaCnpjAnswer, ReceitaCnpjProvider } from "./branch-receita.types.js";
import { createSerproCnpjSecretReader } from "./branch-receita.secret.js";

type Fields = Record<string, unknown>;
function pick(value: unknown, keys: string[]) {
  const source = (value ?? {}) as Fields;
  return Object.fromEntries(keys.map(key => [key, typeof source[key] === "string" ? source[key] : null]));
}
export function project(raw: Fields) {
  return {
    ...pick(raw, ["legalName", "tradeName"]),
    address: pick(raw.address, ["street", "number", "complement", "district", "city", "state", "postalCode", "ibgeCode"]),
    primaryCnae: pick(raw.primaryCnae, ["code", "description"]),
    situation: pick(raw.situation, ["status", "statusDate"]),
  };
}
export function usage(used: number, limit: number) {
  return { used, limit, remaining: Math.max(0, limit - used), nearLimit: used >= limit * 0.8 };
}

type Answer = ReceitaCnpjAnswer;
export type ReceitaConfig = {
  cnpjProvider?: ReceitaCnpjProvider;
  provider?: (cnpj: string, signal: AbortSignal) => Promise<Answer>;
  limit?: number;
  ttlHours?: number;
  timeoutMs?: number;
};
export function receitaConfig(env: NodeJS.ProcessEnv = process.env,
  dependencies: Pick<SerproCnpjProviderOptions, "readSecret" | "fetchImpl"> = {}): ReceitaConfig {
  const limit = Number(env.SERPRO_CNPJ_MONTHLY_LIMIT ?? 10);
  return {
    cnpjProvider: new SerproCnpjProvider({
      enabled: env.SERPRO_CNPJ_ENABLED === "true",
      baseUrl: env.SERPRO_CNPJ_BASE_URL,
      tokenUrl: env.SERPRO_CNPJ_TOKEN_URL,
      ...dependencies,
      readSecret: dependencies.readSecret ?? (env.SERPRO_CNPJ_ENABLED === "true"
        ? createSerproCnpjSecretReader(env.SERPRO_CNPJ_SECRET_FILE) : undefined),
    }),
    limit: Number.isSafeInteger(limit) && limit >= 10 && limit <= 50 ? limit : NaN,
    ttlHours: Number(env.SERPRO_CNPJ_CACHE_TTL_HOURS ?? 0),
    timeoutMs: Number(env.SERPRO_CNPJ_TIMEOUT_MS ?? 5000),
  };
}

function error(status: number, code: string, reason: string) {
  return { status, body: { error: { code, reason } } };
}

export async function lookupReceita(actor: Pick<BranchActorContext, "tenantId" | "userId">,
  cnpj: unknown, config: ReceitaConfig = {}) {
  if (typeof cnpj !== "string" || !/^\d{14}$/.test(cnpj) || !isValidCnpj(cnpj)) {
    return error(422, "RECEITA_INVALID", "invalid_cnpj");
  }
  const { limit = 10, ttlHours = 0, timeoutMs = 5000 } = config;
  // A função injetada mantém o arnês antigo. Runtime usa a porta Serpro, com leitor do cofre e flag explícita.
  const provider = config.provider ?? (config.cnpjProvider?.ready ? config.cnpjProvider.lookup.bind(config.cnpjProvider) : undefined);
  const configured = config.provider
    ? !!process.env.SERPRO_CNPJ_API_KEY && !!process.env.SERPRO_CNPJ_BASE_URL
    : config.cnpjProvider?.ready === true;
  if (!provider || !configured ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 || !Number.isFinite(ttlHours) || ttlHours < 0) {
    return error(503, "RECEITA_UNAVAILABLE", "provider_not_configured");
  }
  const { prisma } = await import("../../database/prisma.js");
  const { tenantId, userId } = actor;
  const id = randomUUID();
  const reservation = await withTenantRls(prisma, tenantId, async tx => {
    const [clock] = await tx.$queryRaw<{month:string; now:Date}[]>`
      SELECT to_char(now() AT TIME ZONE 'America/Sao_Paulo','YYYY-MM-01') AS month, now() AS now`;
    const month = clock!.month;
    await tx.$executeRaw`INSERT INTO branch_receita_monthly_usage(month) VALUES (${month}::date)
      ON CONFLICT DO NOTHING`;
    const [quota] = await tx.$queryRaw<{used_count:number}[]>`
      SELECT used_count FROM branch_receita_monthly_usage WHERE month=${month}::date FOR UPDATE`;
    const used = quota!.used_count;
    // Prazo zero = sem reaproveitar: quem esperou na trava não pode herdar a consulta concorrente que acabou de sair.
    const [hit] = ttlHours === 0 ? [] : await tx.$queryRaw<{result:Fields; created_at:Date}[]>`
      SELECT result, created_at FROM branch_receita_lookups
      WHERE tenant_id=${tenantId}::uuid AND cnpj=${cnpj} AND status='FOUND' AND billed
      AND created_at > now() - ${ttlHours} * interval '1 hour'
      ORDER BY created_at DESC LIMIT 1`;
    if (!hit && used >= limit) return { month, used, full:true };
    if (!hit) {
      await tx.$executeRaw`UPDATE branch_receita_monthly_usage SET used_count=used_count+1, updated_at=now()
        WHERE month=${month}::date`;
    }
    const checkedAt = hit?.created_at ?? clock!.now;
    const result = hit ? project(hit.result) : null;
    await tx.$executeRaw`INSERT INTO branch_receita_lookups
      (id,tenant_id,performed_by,cnpj,status,billed,result,situation_status,situation_status_date,created_at)
      VALUES (${id}::uuid,${tenantId}::uuid,${userId}::uuid,${cnpj},${hit ? "FOUND":"PENDING"},
      ${!hit},${result ? JSON.stringify(result):null}::jsonb,${result?.situation.status ?? null},
      ${result?.situation.statusDate ?? null}::date,${checkedAt})`;
    return { month, used:used + (hit ? 0 : 1), full:false, result, checkedAt };
  });
  const quota = usage(reservation.used, limit);
  if (reservation.full) return { status:429, body:{ ...error(429,"RECEITA_MONTHLY_LIMIT","monthly_limit_reached").body, usage:quota } };
  const success = (result: ReturnType<typeof project>, cached:boolean) => ({
    status:200, body:{ data:{ lookupId:id, cnpj, status:"FOUND", result, checkedAt:reservation.checkedAt, cached, usage:quota } },
  });
  if (reservation.result) return success(reservation.result,true);

  const signal = AbortSignal.timeout(timeoutMs);
  let answer: Answer;
  try {
    answer = await Promise.race([
      provider(cnpj, signal),
      new Promise<Answer>(resolve => signal.addEventListener("abort", () => resolve({status:503}), {once:true})),
    ]);
  } catch {
    answer = {status:503};
  }
  const projected = [200, 206].includes(answer.status) && answer.result?.cnpj === cnpj
    ? project(answer.result) : null;
  const date = projected?.situation.statusDate;
  const result = projected?.situation.status && typeof date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0,10) === date ? projected : null;
  const status = result ? "FOUND" : answer.status === 404 ? "NOT_FOUND" : "FAILED";
  const refund = status === "FAILED" && answer.billed !== true && ![200,206].includes(answer.status);
  await withTenantRls(prisma,tenantId,async tx => {
    const changed = await tx.$executeRaw`UPDATE branch_receita_lookups SET status=${status},
      billed=${!refund}, result=${result ? JSON.stringify(result):null}::jsonb,
      situation_status=${result?.situation.status ?? null}, situation_status_date=${result?.situation.statusDate ?? null}::date,
      failure_reason=${status === "FAILED" ? (signal.aborted ? "timeout":"provider_unavailable"):null}
      WHERE tenant_id=${tenantId}::uuid AND id=${id}::uuid AND status='PENDING' AND billed`;
    if (refund && changed === 1) {
      await tx.$executeRaw`UPDATE branch_receita_monthly_usage SET used_count=used_count-1, updated_at=now()
        WHERE month=${reservation.month}::date`;
    }
  });
  if (result) return success(result,false);
  return status === "NOT_FOUND" ? error(404,"RECEITA_NOT_FOUND","not_found")
    : error(503,"RECEITA_UNAVAILABLE","provider_unavailable");
}
