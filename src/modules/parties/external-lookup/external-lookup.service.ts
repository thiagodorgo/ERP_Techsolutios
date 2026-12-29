import { createLogger } from "../../../infra/logging/logger.js";
import { resolveUsersReach } from "../../core-saas/access-scope/user-target-reach.js";
import { canAccessScopedResource, canManageUserTarget, canReadUserTarget, isSamePerson, resolveActorAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { ExternalLookupActor, ExternalLookupOutcome, ExternalLookupRepository, VehicleRegistryLookupResult, VehicleRegistryProvider } from "./external-lookup.types.js";
import { ExternalLookupError, ExternalLookupReservationSettledError } from "./external-lookup.types.js";
import { normalizeExternalOwner } from "./external-lookup.normalize.js";

const logger = createLogger();

export class ExternalLookupService {
  constructor(
    private readonly repository: ExternalLookupRepository,
    private readonly provider: VehicleRegistryProvider,
    private readonly accessScopes: UserAccessScopeReader,
    private readonly now: () => Date = () => new Date(),
    private readonly usersReach = resolveUsersReach,
  ) {}

  async configureDailyLimit(actor: ExternalLookupActor, userId: string, value: unknown): Promise<{ userId: string; dailyLimit: number | null }> {
    const dailyLimit = parseDailyLimit(value);
    const targetUserId = parseUuid(userId, "userId").toLowerCase();
    // usuario-alvo=teto-gravar
    const { actorScope, scopeOf } = await this.usersReach({
      tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [targetUserId],
    });
    const targetScope = scopeOf(targetUserId);
    const sameUser = isSamePerson(actor.userId, targetUserId);
    if (!canReadUserTarget(actorScope, targetScope, sameUser)) {
      throw new ExternalLookupError(404, "USER_NOT_FOUND", "not_found", "User was not found.");
    }
    if (!canManageUserTarget(actorScope, targetScope, sameUser)) {
      throw new ExternalLookupError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");
    }
    await this.repository.setDailyLimit(actor.tenantId, targetUserId, dailyLimit, actor.userId);
    return { userId, dailyLimit };
  }

  /** L1 (§3.6): só o uso do próprio ator; não reserva, não chama o provedor, não escreve. */
  async getMyState(actor: ExternalLookupActor) {
    const state = await this.repository.getQuotaState(actor.tenantId, actor.userId, this.now());
    const availability = !this.provider.ready ? "PROVIDER_UNAVAILABLE" : state.dailyLimit === null ? "NO_DAILY_LIMIT" : state.remainingToday === 0 ? "LIMIT_REACHED" : "AVAILABLE";
    return { ...state, availability } as const;
  }

  /** L3 (§3.6): a rota exige `tenant_settings:update`; só quem tem teto configurado. */
  async listLimits(actor: ExternalLookupActor, limitValue: unknown, cursorValue: unknown) {
    const page = parsePage(limitValue, cursorValue, 50, 200);
    // usuario-alvo=teto-lista
    const userIds = await this.repository.listLimitUserIds(actor.tenantId);
    const { actorScope, scopeOf } = await this.usersReach({
      tenantId: actor.tenantId, actorUserId: actor.userId, userIds,
    });
    const allowedUserIds = actorScope.organizationWide ? undefined : userIds.filter((id) =>
      canReadUserTarget(actorScope, scopeOf(id), isSamePerson(actor.userId, id)),
    );
    return this.repository.listLimits(actor.tenantId, this.now(), { ...page, allowedUserIds });
  }

  /**
   * L2 (§3.6): histórico do processo pela rota, com a MESMA redução de escopo do POST
   * aplicada ANTES de ler qualquer chamada
   * (404 outra organização, 403 `scope_forbidden`, 422 id inválido).
   */
  async listProcessCalls(actor: ExternalLookupActor, processIdValue: string, limitValue: unknown, cursorValue: unknown) {
    const processId = parseUuid(processIdValue, "processId");
    const page = parsePage(limitValue, cursorValue, 20, 100);
    const context = await this.repository.getContext(actor.tenantId, processId);
    if (!context) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, { yardId: context.yardId, authorityId: context.authorityId })) {
      throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN", "scope_forbidden", "The process is outside the actor access scope.");
    }
    return this.repository.listCallsByProcess(actor.tenantId, context.processId, page);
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
    if (!this.provider.ready) {
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }
    // Emenda 1 §E1.2.2 item 1 — registro ANTES da chamada: a reserva (com o processo) é confirmada antes do provedor.
    const reservation = await this.repository.reserve(actor.tenantId, actor.userId, this.now(), context.processId);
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
      await this.repository.recordFailure(common, safeFailureReason(error));
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }
    if (result.status === "FOUND") {
      const owner = normalizeExternalOwner(result.owner);
      if (!owner) {
        const recorded = await this.repository.recordUnappliedResult({ ...common, result });
        return { ...recorded, remainingToday: reservation.remaining };
      }
      result = { ...result, owner };
    }
    // §3.4 / Emenda 1 §E1.2.2 — um destino só depois da resposta. Se `recordResult` falhar por outro motivo
    // que não a transição já liquidada, tenta-se `recordUnappliedResult` (melhor esforço) e o erro ORIGINAL sobe.
    let recorded: ExternalLookupOutcome;
    try {
      recorded = await this.repository.recordResult({ ...common, result });
    } catch (error) {
      if (error instanceof ExternalLookupReservationSettledError) throw error;
      try {
        await this.repository.recordUnappliedResult({ ...common, result });
      } catch (fallbackError) {
        // Destino (iii): a reserva fica RESERVED (com processo, usuário e hora). Log sem dado pessoal.
        logger.warn({ reservationId: reservation.id, fallback: fallbackError instanceof ExternalLookupError ? fallbackError.reason : "persistence_error" }, "external lookup result not recorded");
      }
      throw error;
    }
    return { ...recorded, remainingToday: reservation.remaining };
  }
}

function parsePage(limitValue: unknown, cursorValue: unknown, fallback: number, maximum: number) {
  const limit = limitValue === undefined ? fallback : Number(limitValue);
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_limit", `limit must be an integer from 1 to ${maximum}.`);
  if (cursorValue !== undefined && (typeof cursorValue !== "string" || !cursorValue)) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_cursor", "cursor must be a non-empty string.");
  return { limit, ...(typeof cursorValue === "string" ? { cursor: cursorValue } : {}) };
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
