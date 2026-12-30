import { env } from "../../config/env.js";
import { createLogger } from "../../infra/logging/logger.js";
import { impoundChargeProcessReader, assertChargeProcessInScope, chargeProcessNotFoundError, type ChargeProcessReader } from "../charging/charge.process-access.js";
import type { AccrualContext, AccrueProcessResult, ChargeActorContext } from "../charging/charge.types.js";
import { resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { resolveDailyTariff, type TariffResolver } from "../tariffs/tariff-resolution.js";
import {
  notMappedError,
  type LegacyCheckQueueFilter,
  type LegacyCheckRepository,
} from "./legacy-billed-period-check-prisma.repository.js";
import { buildLegacyCheckEffect, toLegacyCheckQueueDto, toLegacyCheckReviewDto, type LegacyCheckQueueStatus } from "./legacy-billed-period-check.dto.js";
import { assertLegacyThroughDay, invalid, legacyCheckDays, parseDay, parseLegacyBatchBody, parseLegacyCheckBody, parseReviewOtherCharges } from "./legacy-billed-period-check.validators.js";
import { ReleaseError } from "./release.types.js";
import { parseRequiredUuid } from "./release.validators.js";

const logger = createLogger();
const QUEUE_STATUSES: readonly LegacyCheckQueueStatus[] = ["pending", "divergent", "confirmed", "promoted"];

export type LegacyCheckPorts = {
  readonly repository: LegacyCheckRepository;
  readonly getProcess: ChargeProcessReader; // o leitor da custódia: fora do recorte = 404
  readonly accessScopes: UserAccessScopeReader;
  readonly accrueProcess: (tenantId: string, processId: string, now: Date, actorId?: string) => Promise<AccrueProcessResult>;
  readonly resolveTariff: TariffResolver;
  readonly clock?: () => Date;
};

// B-LEG-M03-CONFERENCIA-PERIODO (F2) — a pessoa compara com o recibo antigo e registra "conferido" ou "divergente". O ERP
// cobra só do dia seguinte ao último dia que o antigo cobrou e recebeu.
export class LegacyBilledPeriodCheckService {
  constructor(private readonly ports: LegacyCheckPorts) {}

  async register(actor: ChargeActorContext, processId: string, body: unknown) {
    const id = await this.assertProcessAccess(actor, processId);
    const input = parseLegacyCheckBody(body);
    const scope = await this.resolveScope(actor);
    const canPostNewItems = this.canPostNewItems(actor, scope);
    if (input.otherCharges?.newItems.some((item) => !("serviceCatalogId" in item)) && !canPostNewItems) {
      throw new ReleaseError(403, "FORBIDDEN", "charge_permission_required", "Acesso não permitido. Lançar cobrança com valor digitado exige a permissão própria e a organização inteira; marque uma já lançada ou peça a quem a tem."); // LEGACY_CHECK_CREATE
    }
    const now = this.now();
    const registered = await this.ports.repository.register({ ...input, tenantId: actor.tenantId, processId: id, actor, now });
    const posting = registered.status === "confirmed"
      ? await this.postMissingDailies(actor, id, now)
      : { postedDailies: 0, postingBlocked: false };
    return {
      id: registered.id,
      status: registered.status,
      legacyBilledThrough: registered.legacyBilledThrough,
      checkedAt: registered.checkedAt.toISOString(),
      effect: { reversedDailies: registered.reversedDailies, ...posting },
    };
  }

  async review(actor: ChargeActorContext, processId: string, throughQuery: unknown, otherChargesQuery?: unknown) {
    const id = await this.assertProcessAccess(actor, processId);
    const scope = await this.resolveScope(actor);
    const canPostNewItems = this.canPostNewItems(actor, scope);
    // Sem data = "o sistema antigo não cobrou nada".
    const through = throughQuery === undefined || throughQuery === "" ? null : parseDay(throughQuery);
    const otherCharges = parseReviewOtherCharges(otherChargesQuery);
    const rawSource = await this.ports.repository.review(actor, id);
    const source = actor.permissions.includes("legacy_archive:read_financial") && scope.organizationWide
      ? rawSource : { ...rawSource, evidence: null, previousEvidenceSettledAmount: undefined, largerProof: null };
    const now = this.now();
    if (!source.context?.enteredAt) return toLegacyCheckReviewDto(source, null, null, canPostNewItems, now);
    const context: AccrualContext & { enteredAt: Date } = { ...source.context, enteredAt: source.context.enteredAt };
    const days = legacyCheckDays(context, now);
    if (source.block === "legacy_billed_period_not_applicable" || source.block === "legacy_billed_period_promoted_undecided") {
      return toLegacyCheckReviewDto(source, days, null, canPostNewItems, now);
    }
    // Só o limite de datas: a revisão mostra o efeito do adiantado antes de a pessoa escrever o motivo.
    if (through !== null) assertLegacyThroughDay({ prepaid: true }, through, "", days);
    const tariff = context.dailyServiceCatalogId
      ? await resolveDailyTariff(this.ports.resolveTariff, {
        tenantId: actor.tenantId,
        dailyServiceCatalogId: context.dailyServiceCatalogId,
        scope: context.scope,
        branchId: context.branchId,
        vehicleCategory: context.vehicleCategory,
        date: context.enteredAt, // a mesma data que o motor usa: a tarifa vigente na entrada
      })
      : undefined;
    const effect = buildLegacyCheckEffect({
      context, lines: source.lines, through, otherCharges, paidOnText: source.legacy.paidOn, days, unitPrice: tariff?.unitPrice, now,
    });
    return toLegacyCheckReviewDto(source, days, effect, canPostNewItems, now);
  }

  async queue(actor: ChargeActorContext, query: Record<string, unknown>) {
    this.assertTenantIdentity(actor);
    const filter = parseQueueFilter(query);
    return toLegacyCheckQueueDto(await this.ports.repository.queue(actor, filter, this.now()), filter);
  }

  // B-LEG-M03-CONFERENCIA-PERIODO (F4) — lote. Um item recusado não derruba os outros; cada registro é uma transação
  // no repositório, e cada aceite lança as diárias que faltam (como no ato individual).
  async batch(actor: ChargeActorContext, body: unknown) {
    this.assertTenantIdentity(actor);
    const input = parseLegacyBatchBody(body);
    // A paridade com o ato individual: quem lançar cobrança digitada no lote precisa de charging:create E ver a
    // organização inteira (canPostNewItems). Conferido no servidor antes de qualquer escrita; o repositório recusa
    // item a item quem não tem.
    const scope = await this.resolveScope(actor);
    const canPostNewItems = this.canPostNewItems(actor, scope);
    const now = this.now();
    const result = await this.ports.repository.registerBatch({ tenantId: actor.tenantId, actor, now, items: input.items, canPostNewItems });
    const results: Record<string, unknown>[] = [];
    let acceptedCount = 0;
    let refusedCount = 0;
    for (const item of result.results) {
      if (!item.accepted) {
        refusedCount += 1;
        results.push({
          processId: item.processId, accepted: false, reason: item.reason, message: item.message,
          ...(item.statusCode === undefined ? {} : { statusCode: item.statusCode }),
          ...(item.currentSettledAmount === undefined ? {} : { currentSettledAmount: item.currentSettledAmount }),
        });
        continue;
      }
      acceptedCount += 1;
      const posting = await this.postMissingDailies(actor, item.processId, now);
      results.push({
        processId: item.processId,
        accepted: true,
        verdict: item.verdict,
        checkId: item.checkId,
        status: item.status,
        legacyBilledThrough: item.legacyBilledThrough,
        effect: { postedDailies: posting.postedDailies, postingBlocked: posting.postingBlocked },
      });
    }
    return { results, acceptedCount, refusedCount, acknowledgedCount: input.acknowledgedCount };
  }

  // Depois do commit, o motor lança o que ficou devido. Se faltar tarifa, o registro vale e a varredura tenta de novo; a
  // liberação segue recusando enquanto faltar diária.
  private async postMissingDailies(actor: ChargeActorContext, processId: string, now: Date) {
    try {
      const result = await this.ports.accrueProcess(actor.tenantId, processId, now, actor.userId);
      return { postedDailies: result.accrued, postingBlocked: result.errors > 0 };
    } catch (error) {
      logger.error({ err: error, tenantId: actor.tenantId, processId }, "legacy-check: a conferência foi gravada e o lançamento das diárias falhou; a varredura tenta de novo");
      return { postedDailies: 0, postingBlocked: true };
    }
  }

  // Fora do recorte, de outra organização ou inexistente: o mesmo 404.
  private async assertProcessAccess(actor: ChargeActorContext, processId: string): Promise<string> {
    this.assertTenantIdentity(actor);
    const id = parseRequiredUuid(processId, "processId");
    await assertChargeProcessInScope(actor, id, this.ports.getProcess, chargeProcessNotFoundError);
    return id;
  }

  private resolveScope(actor: ChargeActorContext): Promise<EffectiveUserAccessScope> {
    return resolveActorAccessScope(this.ports.accessScopes, actor);
  }

  // Valor digitado só para quem lança cobrança nova (charging:create) E vê a empresa inteira. A revisão devolve o
  // mesmo valor ao frontend para esconder ou mostrar o botão de "nova cobrança".
  private canPostNewItems(actor: ChargeActorContext, scope: EffectiveUserAccessScope): boolean {
    return actor.permissions.includes("charging:create") && scope.organizationWide; // TYPED_AMOUNT_WHOLE_COMPANY
  }

  private assertTenantIdentity(actor: ChargeActorContext): void {
    if (actor.roles.includes("platform_admin") || actor.roles.includes("super_admin")) {
      throw new ReleaseError(403, "FORBIDDEN", "platform_identity_forbidden", "Acesso não permitido.");
    }
  }

  private now(): Date {
    return this.ports.clock?.() ?? new Date();
  }
}

function parseQueueFilter(query: Record<string, unknown>): LegacyCheckQueueFilter {
  const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const status = text(query.status);
  if (status !== undefined && !(QUEUE_STATUSES as readonly string[]).includes(status)) throw invalid("invalid_status", "Situação inválida.");
  const q = text(query.q);
  if (q !== undefined && q.length > 100) throw invalid("invalid_query", "A busca tem no máximo 100 caracteres.");
  const yardId = text(query.yard_id);
  return {
    status: status as LegacyCheckQueueStatus | undefined,
    yardId: yardId === undefined ? undefined : parseRequiredUuid(yardId, "yard_id"),
    q,
    limit: whole(query.limit, 50, 1, 100, "limit"),
    offset: whole(query.offset, 0, 0, 1_000_000, "offset"),
    batchAccess: query.batch_access === "1",
    batchCandidates: query.batch_candidates === "1",
  };
}

function whole(value: unknown, fallback: number, min: number, max: number, field: string): number {
  if (value === undefined || value === "") return fallback;
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!(parsed >= min && parsed <= max)) throw invalid("invalid_page", `${field} tem de ser um número inteiro de ${min} a ${max}.`);
  return parsed;
}

// ── runtime ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Sem banco não existe carga do sistema antigo: todo processo é comum e a fila é vazia.
const memoryRepository: LegacyCheckRepository = {
  register: async () => { throw notMappedError({ promotedFromArchive: false }); },
  review: async () => ({
    status: "not_applicable", block: "legacy_billed_period_not_applicable", history: [], legacy: { paidOn: null }, lines: [], context: undefined,
  }),
  queue: async () => ({ rows: [], total: 0, counts: { pending: 0, divergent: 0, confirmed: 0, promoted: 0 }, pendingByYard: [] }),
  registerBatch: async () => ({ results: [] }),
};

let defaultServicePromise: Promise<LegacyBilledPeriodCheckService> | undefined;

export function createDefaultLegacyBilledPeriodCheckService(): Promise<LegacyBilledPeriodCheckService> {
  defaultServicePromise ??= buildDefaultService();
  return defaultServicePromise;
}

async function buildDefaultService(): Promise<LegacyBilledPeriodCheckService> {
  const { createDefaultChargeService } = await import("../charging/charge.service.js");
  const { createResolveTariff } = await import("../tariffs/tariff-resolution.js");
  const shared = {
    getProcess: impoundChargeProcessReader,
    accrueProcess: async (...args: Parameters<LegacyCheckPorts["accrueProcess"]>) => (await createDefaultChargeService()).accrueProcess(...args),
    resolveTariff: await createResolveTariff(),
  };
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return new LegacyBilledPeriodCheckService({
      ...shared,
      repository: memoryRepository,
      accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    });
  }
  const { prisma } = await import("../../database/prisma.js");
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  const { RlsPrismaLegacyCheckRepository } = await import("./legacy-billed-period-check-prisma.repository.js");
  return new LegacyBilledPeriodCheckService({
    ...shared,
    repository: new RlsPrismaLegacyCheckRepository(prisma),
    accessScopes: new RlsUserAccessScopeRepository(prisma),
  });
}
