import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { ExternalLookupActor, ExternalLookupOutcome, ExternalLookupRepository, VehicleRegistryLookupResult, VehicleRegistryProvider } from "./external-lookup.types.js";
import { ExternalLookupError } from "./external-lookup.types.js";

export class ExternalLookupService {
  constructor(
    private readonly repository: ExternalLookupRepository,
    private readonly provider: VehicleRegistryProvider,
    private readonly accessScopes: UserAccessScopeReader,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async configureDailyLimit(actor: ExternalLookupActor, userId: string, value: unknown): Promise<{ userId: string; dailyLimit: number | null }> {
    const dailyLimit = parseDailyLimit(value);
    await this.repository.setDailyLimit(actor.tenantId, parseUuid(userId, "userId"), dailyLimit, actor.userId);
    return { userId, dailyLimit };
  }

  async lookupOwner(actor: ExternalLookupActor, processIdValue: string): Promise<ExternalLookupOutcome & { remainingToday: number }> {
    const processId = parseUuid(processIdValue, "processId");
    const context = await this.repository.getContext(actor.tenantId, processId);
    if (!context) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    // A1 (VOLTA conf-pr711-seg-7-4, RBAC_MATRIX.md:93): a permissão de ação NÃO autoriza o objeto —
    // o processo é reduzido ao UserAccessScope persistido do ator ANTES de reservar cota ou chamar o provedor.
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, { yardId: context.yardId, authorityId: context.authorityId })) {
      throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN", "scope_forbidden", "The process is outside the actor access scope.");
    }
    const reservation = await this.repository.reserve(actor.tenantId, actor.userId, this.now());
    const common = {
      tenantId: actor.tenantId,
      userId: actor.userId,
      processId: context.processId,
      source: this.provider.source,
      unitCost: this.provider.unitCost,
      currency: this.provider.currency,
      reservation,
    };
    // t1-10: o erro do PROVEDOR (consulta externa não aconteceu) devolve a reserva e grava FAILED
    // na mesma transação. Erro ao PERSISTIR um sucesso externo é outra coisa: a consulta aconteceu
    // e a cota permanece consumida — o erro sobe sem compensação.
    let result: VehicleRegistryLookupResult;
    try {
      result = await this.provider.lookupOwnerByPlate(context.plate);
    } catch (error) {
      if (error instanceof ExternalLookupError) throw error;
      await this.repository.recordFailure(common, safeFailureReason(error));
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }
    const recorded = await this.repository.recordResult({ ...common, result });
    return { ...recorded, remainingToday: reservation.remaining };
  }
}

function parseDailyLimit(value: unknown): number | null {
  if (value === null) return null;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 10_000) {
    throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_daily_limit", "daily_limit must be null or an integer from 1 to 10000.");
  }
  return Number(value);
}

function parseUuid(value: string, field: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ExternalLookupError(422, "VALIDATION_ERROR", `invalid_${field}`, `${field} must be a UUID.`);
  }
  return value;
}

function safeFailureReason(error: unknown): string {
  if (error instanceof Error && /timeout/i.test(error.name)) return "timeout";
  return "provider_unavailable";
}
