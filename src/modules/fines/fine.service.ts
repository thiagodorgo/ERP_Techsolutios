import { randomUUID } from "node:crypto";
import { deriveCompetencia } from "../../config/business-time.js";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { assertFleetSourceTitleAccess, newFleetYardAccess, reconcileFleetCostInUnit } from "../fleet-finance/fleet-cost-link.js";
import {
  confirmReviewedPayable, fleetPayableSnapshot, isFleetPayableReviewPending, parseFleetPayableSelection, requireFleetPayableReview,
} from "../fleet-finance/fleet-payable-review.js";
import type { FleetCost } from "../fleet-finance/fleet-cost.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import { responsibleAccess, type ResponsibleReferences } from "../operator-profiles/responsible-access.js";
import { env } from "../../config/env.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { createDefaultFinancialTitleService } from "../financial-titles/financial-title.service.js";
import { createDefaultProfessionalStatementService, getMemoryProfessionalStatementRepositoryForTests, type ProfessionalStatementService } from "../professional-statements/professional-statement.service.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import { InMemoryFineRepository, type FineRepository } from "./fine.repository.js";
import type {
  CreateFineInput,
  Fine,
  FineActorContext,
  ListFinesInput,
  ListFinesResult,
  UpdateFineInput,
} from "./fine.types.js";
import { DEFAULT_FINE_STATUS, FINE_CANCEL_ROLES, FineError } from "./fine.types.js";
import {
  assertFineStatusTransition,
  parseFineStatus,
  parseLimit,
  parseNumeroAuto,
  parseOffset,
  parseOptionalDate,
  parseOptionalDescricao,
  parseOptionalDueWithinDays,
  parseOptionalFineStatus,
  parseOptionalNumeroAuto,
  parseOptionalOrgao,
  parseOptionalPontos,
  parseOptionalSearch,
  parseOptionalUserId,
  parseOptionalUuid,
  parseOptionalValor,
  parseOrgao,
  parsePontos,
  parseRequiredDate,
  parseRequiredUuid,
  parseResponsibleInstallmentTotal,
  parseValor,
  readOptionalBoolean,
} from "./fine.validators.js";

type RawRecord = Record<string, unknown>;

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Ω4C PR-07 — payload do efeito de domínio que lança o débito da multa no extrato do profissional
 * (D-Ω4C-MULSEG-STATEMENT-EFFECT). O serviço fixa entryType='fine'/direction='debit'/sourceType='fine' na
 * fronteira (a multa nunca escreve tipo/direção arbitrários — MUL-esc); amount = `fine.valor` REAL (nunca
 * fabricado). É um efeito service→service (NÃO exige `professional_statements:create` do usuário).
 */
export type FineResponsibleStatementInput = {
  readonly fine: Fine;
  readonly operatorProfileId: string;
  readonly installmentTotal: number;
};

/**
 * G1 · CA-F4-MULTA — leitura mínima do débito ATIVO da multa no extrato (uma linha por parcela), usada
 * pela correção de valor: `installmentTotal` preserva o plano original no novo lançamento e `status`
 * expõe a parcela já descontada (settled) que trava o estorno (RN-EXT-01 → 409 statement_entry_locked).
 */
export type FineActiveStatementDebit = {
  readonly amount: number;
  readonly installmentTotal: number;
  readonly status: string;
};

/**
 * Tenant-scoped reads used to enforce cross-entity rules. Each resolver receives
 * the acting tenant context so a cross-tenant / missing id resolves to "not
 * found" and is rejected as an invalid reference (400).
 * - `resolveVehicle` validates the REQUIRED `vehicle_id`.
 * - `resolveDriver` validates the OPTIONAL `driver_id` (a User). There is no hard
 *   FK for the driver: it is verified here as an in-tenant user.
 */
type FineStatementEffects = Pick<
  FineReferenceResolvers,
  "createResponsibleStatementDebit" | "removeResponsibleStatementDebit" | "findActiveResponsibleStatementDebit"
>;

export type FineCostContext = {
  readonly fines: FineRepository;
  readonly finance?: FinancialUowContext;
  readonly scope?: EffectiveUserAccessScope;
  readonly statementEffects: FineStatementEffects;
};

export interface FineCostUnit {
  run<T>(actor: FineActorContext, fineIds: readonly string[], work: (unit: FineCostContext) => Promise<T>): Promise<T>;
}

export type FineReferenceResolvers = ResponsibleReferences & {
  readonly costUnit?: FineCostUnit;
  readonly resolveVehicle?: (actor: FineActorContext, id: string) => Promise<boolean>;
  readonly resolveDriver?: (actor: FineActorContext, id: string) => Promise<boolean>;
  // Efeito de domínio: cria o débito da multa no extrato do profissional (RN-MUL-01). Idempotente por origem.
  readonly createResponsibleStatementDebit?: (actor: FineActorContext, input: FineResponsibleStatementInput) => Promise<void>;
  // Efeito inverso: retira o débito do extrato (soft-delete do grupo). Respeita RN-EXT-01 (settled → 409).
  readonly removeResponsibleStatementDebit?: (actor: FineActorContext, fineId: string) => Promise<void>;
  // Guarda either/or (D-Ω4C-MULSEG-DISPOSITION): há débito ATIVO desta multa no extrato?
  readonly hasActiveStatementDebit?: (actor: FineActorContext, fineId: string) => Promise<boolean>;
  // G1 · CA-F4-MULTA — grupo de débito ATIVO da multa no extrato, por parcela: base da correção de valor
  // com recuperação em curso (preserva o plano de parcelas; parcela já descontada → recusa pelo trilho do estorno).
  readonly findActiveResponsibleStatementDebit?: (
    actor: FineActorContext,
    fineId: string,
  ) => Promise<readonly FineActiveStatementDebit[]>;
  // Guarda either/or: há título de contas a pagar ATIVO desta multa?
  readonly hasActivePayable?: (actor: FineActorContext, fineId: string) => Promise<boolean>;
};

export class FineService {
  constructor(
    private readonly repository: FineRepository,
    private readonly references: FineReferenceResolvers = {},
  ) {}

  async list(actor: FineActorContext, query: RawRecord): Promise<ListFinesResult> {
    const dueWithinDays = parseOptionalDueWithinDays(query.due_within_days ?? query.dueWithinDays);
    const prazoFrom = parseOptionalDate(query.prazo_from ?? query.prazoFrom, "prazoFrom");
    const explicitPrazoTo = parseOptionalDate(query.prazo_to ?? query.prazoTo, "prazoTo");

    const input: ListFinesInput = {
      tenantId: actor.tenantId,
      visibleTo: actor.userId,
      vehicleId: parseOptionalUuid(query.vehicle_id ?? query.vehicleId, "vehicleId"),
      driverId: parseOptionalUserId(query.driver_id ?? query.driverId, "driverId"),
      status: parseOptionalFineStatus(query.status),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      // `due_within_days` is sugar for prazoTo = now + N days (finds fines coming
      // due soon). An explicit prazo_to takes precedence when both are provided.
      prazoFrom,
      prazoTo: explicitPrazoTo ?? (dueWithinDays !== undefined ? new Date(Date.now() + dueWithinDays * MILLIS_PER_DAY) : undefined),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.list(input);
  }

  async create(actor: FineActorContext, body: RawRecord): Promise<Fine> {
    const vehicleId = parseRequiredUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    await this.assertVehicleReference(actor, vehicleId);

    const driverId = parseOptionalUserId(body.driver_id ?? body.driverId, "driverId");
    if (driverId !== undefined) {
      await this.assertDriverReference(actor, driverId);
    }

    // RN-MUL-01 — condutor responsável (operator_profile). Setar no create → débito no extrato desse profissional.
    const responsibleOperatorProfileId = parseOptionalUuid(
      body.responsible_operator_profile_id ?? body.responsibleOperatorProfileId,
      "responsibleOperatorProfileId",
    );
    if (responsibleOperatorProfileId !== undefined) {
      await this.assertResponsibleReference(actor, responsibleOperatorProfileId);
    }
    const responsibleInstallmentTotal = parseResponsibleInstallmentTotal(
      body.responsible_installment_total ?? body.responsibleInstallmentTotal,
    );

    // A fine always starts on `recebida`; later status changes go through the
    // PATCH state machine (R3.1).
    const id = randomUUID();
    const input: CreateFineInput = {
      id,
      tenantId: actor.tenantId,
      vehicleId,
      driverId,
      responsibleOperatorProfileId,
      numeroAuto: parseNumeroAuto(body.numero_auto ?? body.numeroAuto),
      dataInfracao: parseRequiredDate(body.data_infracao ?? body.dataInfracao, "dataInfracao"),
      orgao: parseOrgao(body.orgao),
      descricao: parseOptionalDescricao(body.descricao),
      valor: parseValor(body.valor),
      pontos: parsePontos(body.pontos),
      prazoRecurso: parseOptionalDate(body.prazo_recurso ?? body.prazoRecurso, "prazoRecurso"),
      prazoPagamento: parseOptionalDate(body.prazo_pagamento ?? body.prazoPagamento, "prazoPagamento"),
      status: DEFAULT_FINE_STATUS,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    assertCreationRequirements("fine", { driver_or_responsible: driverId ?? responsibleOperatorProfileId });

    return this.runCostUnit(actor, id, async (unit) => {
      const created = await unit.fines.create(input);
      const accountingPosting = unit.finance && created.prazoPagamento
        ? await reconcileFineCost(unit.finance, actor, created, undefined, unit.scope)
        : undefined;
      await this.applyResponsibleStatementEffect(actor, created, responsibleInstallmentTotal, unit.statementEffects);
      return accountingPosting ? { ...created, accountingPosting } : created;
    });
  }

  async get(actor: FineActorContext, fineId: string): Promise<Fine> {
    return this.getEntity(actor, fineId);
  }

  async update(actor: FineActorContext, fineId: string, body: RawRecord): Promise<Fine> {
    const id = parseRequiredUuid(fineId, "fineId");
    return this.runCostUnit(actor, id, (unit) => this.updateInUnit(actor, id, body, unit));
  }

  private async updateInUnit(actor: FineActorContext, fineId: string, body: RawRecord, unit: FineCostContext): Promise<Fine> {
    const current = await this.getEntity(actor, fineId, unit.fines);

    const driverId = parseOptionalUserId(body.driver_id ?? body.driverId, "driverId");
    if (driverId !== undefined && driverId !== current.driverId) {
      await this.assertDriverReference(actor, driverId);
    }

    const nextStatus =
      body.status === undefined || body.status === null || body.status === ""
        ? undefined
        : parseFineStatus(body.status);

    if (nextStatus !== undefined && nextStatus !== current.status) {
      // R3.1 — restricted state machine (422 on invalid transition).
      assertFineStatusTransition(current.status, nextStatus);
      // Cancelling is admin-only (403 for a non-admin actor).
      if (nextStatus === "cancelada") {
        this.assertCancelPermission(actor);
      }
    }

    // RN-MUL-01/RN-MUL-02 — transição do condutor responsável (tri-estado):
    //  - ausente no corpo  → não muda (undefined)
    //  - null/""           → LIMPAR (retira o débito do extrato; RN-EXT-01: settled → 409)
    //  - uuid              → SETAR/TROCAR (valida o alcance e cria o débito da recuperação)
    const responsibleProvided =
      body.responsible_operator_profile_id !== undefined || body.responsibleOperatorProfileId !== undefined;
    const responsibleInstallmentTotal = parseResponsibleInstallmentTotal(
      body.responsible_installment_total ?? body.responsibleInstallmentTotal,
    );
    let nextResponsible: string | null | undefined;
    if (responsibleProvided) {
      // NÃO usar `??` aqui: `null` (limpar) colapsaria para o RHS. Prefere a chave snake quando presente.
      const raw =
        body.responsible_operator_profile_id !== undefined
          ? body.responsible_operator_profile_id
          : body.responsibleOperatorProfileId;
      nextResponsible = raw === null || raw === "" ? null : parseRequiredUuid(raw, "responsibleOperatorProfileId");
    }

    const isSetOrChange = nextResponsible != null && nextResponsible !== current.responsibleOperatorProfileId;
    const isClear = nextResponsible === null && current.responsibleOperatorProfileId !== undefined;
    // Valida o alcance dos dois condutores antes de aplicar a transição.
    if (isSetOrChange || isClear) {
      await this.assertResponsibleReference(actor, nextResponsible ?? null, current.responsibleOperatorProfileId);
    }
    const input: UpdateFineInput = {
      tenantId: actor.tenantId,
      fineId,
      driverId,
      responsibleOperatorProfileId: nextResponsible,
      numeroAuto: parseOptionalNumeroAuto(body.numero_auto ?? body.numeroAuto),
      dataInfracao: parseOptionalDate(body.data_infracao ?? body.dataInfracao, "dataInfracao"),
      orgao: parseOptionalOrgao(body.orgao),
      descricao: parseOptionalDescricao(body.descricao),
      valor: parseOptionalValor(body.valor),
      pontos: parseOptionalPontos(body.pontos),
      prazoRecurso: parseOptionalDate(body.prazo_recurso ?? body.prazoRecurso, "prazoRecurso"),
      prazoPagamento: parseOptionalDate(body.prazo_pagamento ?? body.prazoPagamento, "prazoPagamento"),
      status: nextStatus,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    // G1 · CA-F4-MULTA — correção de valor com recuperação do motorista em curso: o débito ATIVO do
    // responsável é ajustado na MESMA unidade, pelo trilho do extrato (RN-MUL-01/RN-EXT-01) — estorno
    // (soft-delete do grupo, sem apagar o histórico) e novo lançamento pelo valor corrigido, preservando
    // o plano de parcelas original (ou o que o corpo trouxer). Com parcela já descontada (settled), o
    // estorno recusa com 409 statement_entry_locked ANTES de gravar e a unidade desfaz tudo (a multa e o
    // título a pagar ficam no valor antigo). Reenvio do mesmo pedido (valor já igual) não toca o extrato.
    const keepsResponsible = !isClear && !isSetOrChange && current.responsibleOperatorProfileId !== undefined;
    const valorChanged = input.valor !== undefined && input.valor !== current.valor;
    let restatedInstallmentTotal: number | undefined;
    if (keepsResponsible && valorChanged) {
      const active = (await unit.statementEffects.findActiveResponsibleStatementDebit?.(actor, current.id)) ?? [];
      if (active.length > 0) {
        const installmentsProvided =
          body.responsible_installment_total !== undefined || body.responsibleInstallmentTotal !== undefined;
        restatedInstallmentTotal = installmentsProvided
          ? responsibleInstallmentTotal
          : (active[0]?.installmentTotal ?? responsibleInstallmentTotal);
      }
    }
    if (isSetOrChange && !(unit.finance && (input.prazoPagamento ?? current.prazoPagamento))) {
      await this.assertNoActivePayable(actor, current.id);
    }
    if (
      isClear ||
      ((isSetOrChange || restatedInstallmentTotal !== undefined) && current.responsibleOperatorProfileId !== undefined)
    ) {
      await unit.statementEffects.removeResponsibleStatementDebit?.(actor, current.id);
    }
    const updated = await unit.fines.update(input);

    if (!updated) {
      throw new FineError(404, "FINE_NOT_FOUND", "not_found", "Fine was not found.");
    }

    let accountingPosting: Fine["accountingPosting"];
    if (unit.finance && updated.prazoPagamento &&
        (input.valor !== undefined || input.orgao !== undefined || input.dataInfracao !== undefined ||
         input.prazoPagamento !== undefined || input.status === "cancelada" || input.status === "deferida" ||
         input.isActive !== undefined)) {
      accountingPosting = await reconcileFineCost(unit.finance, actor, updated, current, unit.scope);
    }
    if (isSetOrChange) {
      await this.applyResponsibleStatementEffect(actor, updated, responsibleInstallmentTotal, unit.statementEffects);
    } else if (restatedInstallmentTotal !== undefined) {
      // G1 · CA-F4-MULTA — novo lançamento da recuperação pelo valor corrigido (o grupo estornado
      // permanece no histórico como soft-delete; idempotência de origem volta a valer sobre o novo).
      await this.applyResponsibleStatementEffect(actor, updated, restatedInstallmentTotal, unit.statementEffects);
    }

    return accountingPosting ? { ...updated, accountingPosting } : updated;
  }

  private runCostUnit<T>(actor: FineActorContext, fineId: string, work: (unit: FineCostContext) => Promise<T>): Promise<T> {
    return this.references.costUnit
      ? this.references.costUnit.run(actor, [fineId], work)
      : work({ fines: this.repository, statementEffects: this.references });
  }

  async listPayableReview(actor: FineActorContext, query: RawRecord) {
    return this.runPayableReview(actor, [], async (unit, finance) => {
      const page = await unit.fines.list({
        tenantId: actor.tenantId, isActive: true, limit: parseLimit(query.limit), offset: parseOffset(query.offset),
      });
      const items = [];
      for (const fine of page.items) {
        const cost = reviewableFineCost(fine);
        if (cost && await isFleetPayableReviewPending(finance, actor.tenantId, "fine", fine.id)) {
          items.push(fleetPayableSnapshot(cost));
        }
      }
      const nextOffset = page.offset + page.items.length;
      return { items, nextOffset: nextOffset < page.total ? nextOffset : null };
    });
  }

  async confirmPayableReview(actor: FineActorContext, body: RawRecord) {
    const items = parseFleetPayableSelection(body.items, "fine");
    return this.runPayableReview(actor, items.map(({ id }) => id), async (unit, finance) => {
      const results = [];
      for (const reviewed of items) {
        const fine = await this.getEntity(actor, reviewed.id, unit.fines);
        results.push(await confirmReviewedPayable(finance, actor, reviewableFineCost(fine), reviewed));
      }
      return results;
    });
  }

  async assertManualPayableAlreadyLinked(actor: FineActorContext, fineId: string): Promise<void> {
    await this.runCostUnit(actor, fineId, async ({ finance }) => {
      if (finance && await isFleetPayableReviewPending(finance, actor.tenantId, "fine", fineId)) {
        throw new FineError(409, "FINE_CONFLICT", "fine_review_required", "Confira e selecione a multa no inventário antes de lançar a primeira conta.");
      }
    });
  }

  private runPayableReview<T>(
    actor: FineActorContext,
    ids: readonly string[],
    work: (unit: FineCostContext, finance: FinancialUowContext) => Promise<T>,
  ): Promise<T> {
    const unit = this.references.costUnit;
    if (!unit) throw new FineError(403, "FINE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    return unit.run(actor, ids, (ctx) => work(ctx, requireFleetPayableReview(ctx.finance, ctx.scope)));
  }

  // O lançamento manual conserva a guarda de disposição. Com título já existente, o rail
  // financeiro pode consultá-lo mesmo quando há recuperação no extrato.
  async assertPayableDispositionAllowed(actor: FineActorContext, fineId: string): Promise<void> {
    await this.getEntity(actor, fineId);
    const resolver = this.references.hasActiveStatementDebit;
    if (resolver && (await resolver(actor, fineId)) && !(await this.references.hasActivePayable?.(actor, fineId))) {
      throw dispositionConflict();
    }
  }

  private async getEntity(actor: FineActorContext, fineId: string, repository = this.repository): Promise<Fine> {
    const fine = await repository.findById(actor.tenantId, parseRequiredUuid(fineId, "fineId"), actor.userId);

    if (!fine) {
      throw new FineError(404, "FINE_NOT_FOUND", "not_found", "Fine was not found.");
    }

    return fine;
  }

  private async assertVehicleReference(actor: FineActorContext, vehicleId: string): Promise<void> {
    const resolver = this.references.resolveVehicle;
    const exists = resolver ? await resolver(actor, vehicleId) : false;

    if (!exists) {
      throw new FineError(
        400,
        "FINE_INVALID",
        "invalid_vehicle_reference",
        "vehicleId does not reference a vehicle in this organization.",
      );
    }
  }

  private async assertDriverReference(actor: FineActorContext, driverId: string): Promise<void> {
    const resolver = this.references.resolveDriver;
    const exists = resolver ? await resolver(actor, driverId) : false;

    if (!exists) {
      throw new FineError(
        400,
        "FINE_INVALID",
        "invalid_driver_reference",
        "driverId does not reference a user in this organization.",
      );
    }
  }

  // MUL-03 — o condutor responsável (operator_profile) deve existir no tenant (a FK composta RESTRICT é o
  // backstop do banco; aqui é o pré-check → 400 cross-tenant, espelhando driver/vehicle).
  private async assertResponsibleReference(
    actor: FineActorContext,
    next: string | null,
    current?: string,
  ): Promise<void> {
    const access = await responsibleAccess(actor, this.references, next, current); // usuario-alvo=multa-responsavel
    if (access === "visivel") {
      throw new FineError(403, "FINE_FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");
    }
    if (access === "ausente") {
      throw new FineError(
        400,
        "FINE_INVALID",
        "invalid_operator_profile_reference",
        "responsibleOperatorProfileId does not reference a professional in this organization.",
      );
    }
  }

  // Either/or (D-Ω4C-MULSEG-DISPOSITION): setar responsável numa multa com payable ATIVO → 409.
  private async assertNoActivePayable(actor: FineActorContext, fineId: string): Promise<void> {
    const resolver = this.references.hasActivePayable;
    if (resolver && (await resolver(actor, fineId))) {
      throw dispositionConflict();
    }
  }

  private async applyResponsibleStatementEffect(
    actor: FineActorContext,
    fine: Fine,
    installmentTotal: number,
    effects: FineStatementEffects,
  ): Promise<void> {
    const resolver = effects.createResponsibleStatementDebit;
    if (!resolver || fine.responsibleOperatorProfileId === undefined) return;
    await resolver(actor, { fine, operatorProfileId: fine.responsibleOperatorProfileId, installmentTotal });
  }

  // A transition to `cancelada` is reserved for organization administrators.
  private assertCancelPermission(actor: FineActorContext): void {
    const isAdmin = actor.roles.some((role) => (FINE_CANCEL_ROLES as readonly string[]).includes(role));

    if (!isAdmin) {
      throw new FineError(
        403,
        "FINE_FORBIDDEN",
        "cancel_requires_admin",
        "Somente um administrador da organização pode cancelar uma multa.",
      );
    }
  }
}

// Disposição antiga, usada pelo rail manual fora do vínculo automático da obrigação.
function dispositionConflict(): FineError {
  return new FineError(
    409,
    "FINE_CONFLICT",
    "fine_disposition_conflict",
    "Esta multa já possui uma disposição ativa. Retire a atual (extrato do profissional ou contas a pagar) antes de aplicar a outra.",
  );
}

async function reconcileFineCost(
  finance: FinancialUowContext,
  actor: FineActorContext,
  fine: Fine,
  previous?: Fine,
  scope?: EffectiveUserAccessScope,
): Promise<Fine["accountingPosting"]> {
  const cost = fineCost(fine, previous !== undefined);
  if (!cost) return undefined;
  const incurredPeriod = deriveCompetencia(cost.incurredAt);
  const current = previous?.dataInfracao.getTime() === fine.dataInfracao.getTime()
    ? await finance.titles.findActiveBySource(actor.tenantId, "fine", fine.id, "payable")
    : undefined;
  const outcome = await reconcileFleetCostInUnit(finance, actor, {
    ...cost,
    incurredAt: current && current.competencia !== incurredPeriod ? current.issueDate : cost.incurredAt,
    postLateAt: previous ? undefined : new Date(),
  }, (title) => assertFleetSourceTitleAccess(title, scope, actor.userId, fine.createdBy),
  newFleetYardAccess(scope, () => new FineError(404, "FINE_NOT_FOUND", "not_found", "Fine was not found.")));
  if ("title" in outcome && outcome.kind !== "removed" && outcome.title.competencia !== incurredPeriod) {
    return { incurredPeriod, postedPeriod: outcome.title.competencia };
  }
  return undefined;
}

function fineCost(fine: Fine, legacy: boolean): FleetCost | undefined {
  if (!fine.prazoPagamento) return undefined;
  return {
    sourceType: "fine", sourceId: fine.id, vehicleId: fine.vehicleId, amount: fine.valor,
    active: fine.isActive, eligible: fine.status !== "cancelada" && fine.status !== "deferida",
    legacy, partyName: fine.orgao,
    incurredAt: fine.dataInfracao, dueDate: fine.prazoPagamento,
    description: `Multa ${fine.numeroAuto}`,
  };
}

function reviewableFineCost(fine: Fine): FleetCost | undefined {
  const cost = fineCost(fine, true);
  if (!cost || !cost.active || !cost.eligible || fine.status === "paga" || fleetPayableSnapshot(cost).amountCents <= 0) {
    return undefined;
  }
  return cost;
}

const memoryRepository = new InMemoryFineRepository();
let defaultServicePromise: Promise<FineService> | undefined;

export function createMemoryFineService(coreService: ICoreSaasService): FineService {
  const references = createDefaultReferenceResolvers(coreService);
  const costUnit: FineCostUnit = {
    async run(actor, fineIds, work) {
      const tenant = await coreService.getTenantForActor(actor.tenantId, actor.tenantId);
      const financeEnabled = normalizeModuleKeys(tenant.modules).includes("finance");
      const { createDefaultFinancialUnitOfWork } = await import("../financial-uow/index.js");
      const financial = await createDefaultFinancialUnitOfWork();
      return financial.run(actor.tenantId, async (finance) => {
        const restore = await Promise.all(fineIds.map(async (id) => {
          const before = await memoryRepository.findById(actor.tenantId, id);
          const restoreStatements = getMemoryProfessionalStatementRepositoryForTests().snapshotSourceForUow(actor.tenantId, "fine", id);
          return () => {
            memoryRepository.restoreForCostUnit(actor.tenantId, id, before);
            restoreStatements();
          };
        }));
        try {
          return await work({ fines: memoryRepository, finance: financeEnabled ? finance : undefined, statementEffects: references });
        } catch (error) {
          for (const revert of restore) revert();
          throw error;
        }
      });
    },
  };
  return new FineService(memoryRepository, { ...references, costUnit });
}

export function getMemoryFineRepositoryForTests(): InMemoryFineRepository {
  return memoryRepository;
}

export async function createDefaultFineService(coreService: ICoreSaasService): Promise<FineService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFineService(coreService);
  }

  defaultServicePromise ??= createPrismaFineService(coreService);

  return defaultServicePromise;
}

export function resetFineRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

/**
 * Returns the SAME repository the default service reads/writes: the shared
 * in-memory singleton in memory mode (so API-created fines are visible), or the
 * Prisma-backed repository in `prisma` mode. Used by the fleet-alerts orchestrator
 * to run the R3.2 "fine due" producer without hand-rolling a repository.
 */
export async function createDefaultFineRepository(): Promise<FineRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return memoryRepository;
  }

  const { createPrismaFineRepository } = await import("./fine-prisma.repository.js");

  return createPrismaFineRepository();
}

async function createPrismaFineService(coreService: ICoreSaasService): Promise<FineService> {
  const { createPrismaFineRepository } = await import("./fine-prisma.repository.js");
  const repository = await createPrismaFineRepository();

  const { createPrismaFineCostUnit } = await import("./fine-cost-unit.js");
  return new FineService(repository, {
    ...createDefaultReferenceResolvers(coreService),
    costUnit: await createPrismaFineCostUnit(),
  });
}

/**
 * Builds tenant-scoped resolvers over the vehicles default service (shared
 * singleton in memory mode) and the core SaaS service (users). A cross-tenant or
 * missing reference resolves to `false`, surfacing as a 400 invalid reference.
 */
function createDefaultReferenceResolvers(coreService: ICoreSaasService): FineReferenceResolvers {
  return {
    resolveVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        await service.getVisible(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    resolveDriver: async (actor, id) => {
      try {
        await coreService.getUserForTenant(id, actor.tenantId);

        return true;
      } catch {
        return false;
      }
    },
    ...createFineStatementEffects(createDefaultProfessionalStatementService),
    // Guardas either/or (leituras derivadas).
    hasActiveStatementDebit: async (actor, fineId) => {
      const service = await createDefaultProfessionalStatementService();
      const active = await service.findActiveBySource(actor, "fine", fineId);
      return active.length > 0;
    },
    hasActivePayable: async (actor, fineId) => {
      const service = await createDefaultFinancialTitleService();
      const active = await service.findActiveBySource(actor, "fine", fineId, "payable");
      return active !== undefined;
    },
  };
}

export function createFineStatementEffects(resolveService: () => Promise<ProfessionalStatementService>): FineStatementEffects {
  return {
    createResponsibleStatementDebit: async (actor, input) => {
      const service = await resolveService();
      await service.createForSource(actor, {
        operatorProfileId: input.operatorProfileId,
        entryType: "fine",
        direction: "debit",
        sourceType: "fine",
        sourceId: input.fine.id,
        amount: input.fine.valor,
        installmentTotal: input.installmentTotal,
        firstDueDate: input.fine.prazoPagamento ?? new Date(),
        description: `Multa ${input.fine.numeroAuto} (${input.fine.orgao})`,
      });
    },
    removeResponsibleStatementDebit: async (actor, fineId) => {
      const service = await resolveService();
      await service.removeForSource(actor, "fine", fineId);
    },
    findActiveResponsibleStatementDebit: async (actor, fineId) => {
      const service = await resolveService();
      const group = await service.findActiveBySource(actor, "fine", fineId);
      return group.map((entry) => ({
        amount: entry.amount,
        installmentTotal: entry.installmentTotal,
        status: entry.status,
      }));
    },
  };
}
