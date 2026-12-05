import { createLogger } from "../../../infra/logging/logger.js";
import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { ExternalLookupActor, ExternalLookupRepository, VehicleRegistryProvider } from "./external-lookup.types.js";
import { ExternalLookupError, ExternalLookupReservationSettledError } from "./external-lookup.types.js";
import type { ExternalVehicleLookupRepository, VehicleLookupContext, VehicleLookupOutcome } from "./external-vehicle-lookup.types.js";

const logger = createLogger();

/**
 * B-LEG-M01-13a1 (§3.2 a §3.6) — consulta PAGA de veículo (placa/BIN) sobre a porta compartilhada.
 *
 * Espelho da irmã `ExternalLookupService.lookupOwner` (regra do espelho, §2): mesma redução de escopo
 * ANTES de qualquer efeito, mesma reserva de cota, mesmos três destinos de uma consulta respondida
 * (§3.5) e o mesmo "falha do provedor devolve a cota". O que muda é o destino do dado: o resultado
 * preenche os campos VAZIOS da ficha do processo (§3.3) e nunca toca a identidade agregadora (§3.3, A1.6).
 *
 * O repositório é o MESMO objeto da irmã (uma integração, uma credencial, uma cota — §3.1).
 */
export class ExternalVehicleLookupService {
  constructor(
    private readonly repository: ExternalLookupRepository & ExternalVehicleLookupRepository,
    private readonly provider: VehicleRegistryProvider,
    private readonly accessScopes: UserAccessScopeReader,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * §3.2 — os portões, nesta ordem. NENHUM deles reserva cota, chama o provedor ou grava linha de
   * chamada (A1.1). `client_action_id` identifica UMA tentativa e vai na RESERVA, não na chamada: a
   * repetição cai em 409 ANTES do provedor, logo nunca se paga duas vezes pela mesma ação (§0.2 N2).
   */
  async lookupVehicle(actor: ExternalLookupActor, processIdValue: string, clientActionIdValue: unknown): Promise<VehicleLookupOutcome & { remainingToday: number }> {
    const processId = parseUuid(processIdValue, "processId");
    const clientActionId = parseClientActionId(clientActionIdValue);
    const context = await this.repository.getVehicleContext(actor.tenantId, processId);
    if (!context) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    await this.assertScopedAccess(actor, context);
    if (context.status === "IN_REMOVAL") {
      // Mesma âncora da correção manual (impound.service.ts `update`): paridade com `ve_confirmado=S` do velho.
      throw new ExternalLookupError(409, "IMPOUND_CONFLICT", "process_not_confirmed", "Only a confirmed custody process can be corrected.");
    }
    if (!context.plate) {
      throw new ExternalLookupError(422, "EXTERNAL_LOOKUP_PLATE_REQUIRED", "plate_required", "The process has no valid plate for external lookup.");
    }
    if (!this.provider.ready) {
      // §3.2 portão 6: sem provedor pronto não nasce reserva nem linha de chamada — a rota responde antes de gastar.
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }
    const reservation = await this.repository.reserve(actor.tenantId, actor.userId, this.now(), context.processId, clientActionId);
    const common = {
      tenantId: actor.tenantId,
      userId: actor.userId,
      processId: context.processId,
      source: this.provider.source,
      // A1.10: o custo da consulta de VEÍCULO é o da porta (`vehicleUnitCost`), nunca o de proprietário.
      unitCost: this.provider.vehicleUnitCost,
      currency: this.provider.currency,
      lookupKind: "VEHICLE" as const,
      reservation,
    };
    let result: Awaited<ReturnType<VehicleRegistryProvider["lookupVehicleByPlate"]>>;
    try {
      result = await this.provider.lookupVehicleByPlate(context.plate);
    } catch (error) {
      // §3.5 — falha do PROVEDOR: a consulta externa não aconteceu, a cota volta e a tentativa fica FAILED.
      await this.repository.recordFailure(common, vehicleFailureReason(error));
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }
    // §3.5 — os três destinos de uma consulta RESPONDIDA (o dinheiro não some): (i) comita tudo;
    // (ii) consome a reserva e grava NOT_APPLIED sem tocar ficha nem cadeia, e o erro ORIGINAL sobe;
    // (iii) a reserva fica RESERVED (conta como uso) com log sem dado pessoal. 201 só no destino (i).
    let recorded: VehicleLookupOutcome;
    try {
      recorded = await this.repository.recordVehicleResult({ ...common, result });
    } catch (error) {
      if (error instanceof ExternalLookupReservationSettledError) throw error;
      try {
        await this.repository.recordUnappliedVehicleResult({ ...common, result });
      } catch (fallbackError) {
        logger.warn(
          { reservationId: reservation.id, fallback: fallbackError instanceof ExternalLookupError ? fallbackError.reason : "persistence_error" },
          "external vehicle lookup result not recorded",
        );
      }
      throw error;
    }
    return { ...recorded, remainingToday: reservation.remaining };
  }

  /**
   * §3.6 — leitura do histórico de VEÍCULO do processo. Mesma autorização de objeto do POST
   * (422/404/403), mesma paginação da irmã, sem reservar, sem chamar o provedor e sem escrever.
   * Sem esta rota o dado pago someria ao recarregar a página (§0.2 N4).
   */
  async listProcessVehicleCalls(actor: ExternalLookupActor, processIdValue: string, limitValue: unknown, cursorValue: unknown) {
    const processId = parseUuid(processIdValue, "processId");
    const page = parsePage(limitValue, cursorValue, 20, 100);
    const context = await this.repository.getVehicleContext(actor.tenantId, processId);
    if (!context) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    await this.assertScopedAccess(actor, context);
    return this.repository.listVehicleCallsByProcess(actor.tenantId, context.processId, page);
  }

  /**
   * ÚNICO ponto de redução ao `UserAccessScope` persistido do ator: o POST e o GET passam por aqui
   * (A1.12, M6). A permissão de ação NÃO autoriza o objeto — RBAC_MATRIX.md:93.
   */
  private async assertScopedAccess(actor: ExternalLookupActor, context: VehicleLookupContext): Promise<void> {
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, { yardId: context.yardId, authorityId: context.authorityId })) {
      throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN", "scope_forbidden", "The process is outside the actor access scope.");
    }
  }
}

/** §3.5 — só os dois motivos conhecidos saem; `timeout` é o marcador de conferência com a fatura (decisão de 04/12). */
export function vehicleFailureReason(error: unknown): string {
  if (error instanceof Error && /timeout/i.test(error.name)) return "timeout";
  return "provider_unavailable";
}

function parsePage(limitValue: unknown, cursorValue: unknown, fallback: number, maximum: number) {
  const limit = limitValue === undefined ? fallback : Number(limitValue);
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_limit", `limit must be an integer from 1 to ${maximum}.`);
  if (cursorValue !== undefined && (typeof cursorValue !== "string" || !cursorValue)) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_cursor", "cursor must be a non-empty string.");
  return { limit, ...(typeof cursorValue === "string" ? { cursor: cursorValue } : {}) };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseUuid(value: string, field: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new ExternalLookupError(422, "VALIDATION_ERROR", `invalid_${field}`, `${field} must be a UUID.`);
  }
  return value;
}

/** §3.2 portão 1 — sem `client_action_id` UUID no corpo não há tentativa: 422 antes de qualquer efeito. */
function parseClientActionId(value: unknown): string {
  if (typeof value !== "string") {
    throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_client_action_id", "client_action_id must be a UUID.");
  }
  return parseUuid(value, "client_action_id");
}
