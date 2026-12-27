import { env } from "../../config/env.js";
import { canAccessRequiredYard, canManageUserTarget, canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveActorReach, resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { getMemoryOperatorProfileRepositoryForTests } from "../operator-profiles/operator-profile.service.js";
import { createMemoryProfessionalStatementService } from "../professional-statements/professional-statement.service.js";
import { classifyCalculationKey } from "./commission-calculation-kind.js";
import { decimalTextToCents, isReservedBasisEventInput, isReservedPolicyInput } from "./commission-engine.js";
import { CommissionRateService } from "./commission-rate.service.js";
import { reconcileTenantCommissionsWithRepository } from "./commission-reconcile.service.js";
import { InMemoryCommissionRepository, type CommissionRepository } from "./commission.repository.js";
import type {
  CommissionActorContext,
  CommissionBasisEvent,
  CommissionCalculation,
  CommissionOverviewResult,
  CommissionPayeeOverviewResult,
  CommissionPayeeRateRecord,
  CommissionPayeeRow,
  CommissionPolicy,
  CommissionReconcileCounts,
  CommissionSettlementCollaborators,
  CommissionStatement,
  CommissionSummaryResult,
  CommissionUnit,
  CreateCommissionPolicyInput,
  ListResult,
  SettleCalculationsResult,
  SettlementLineResult,
  SettlementPayeeResult,
  UpsertPayeeCommissionRateResult,
} from "./commission.types.js";
import { CommissionError } from "./commission.types.js";
import { isWorkOrderSourceType } from "./work-order-cancellation.gate.js";
import {
  assertNonEmptyString,
  isOutsideRange,
  optionalString,
  parseBasisEventStatus,
  parseBoolean,
  parseCalculationIds,
  parseCalculationStatus,
  parseDateRange,
  parseLimit,
  parseNonNegativeNumber,
  parseOffset,
  parseOptionalBucket,
  parseOptionalDate,
  parseOptionalMonth,
  parseOptionalUuid,
  parseOverviewMonths,
  parsePolicyStatus,
  parsePositiveInteger,
  parseRequiredUuid,
  parseSettlementDate,
  parseStatementStatus,
  sanitizeJsonRecord,
} from "./commission.validators.js";

type RawRecord = Record<string, unknown>;

export class CommissionService {
  private readonly rateService: CommissionRateService;

  constructor(
    private readonly repository: CommissionRepository,
    private readonly settlementCollaborators?: CommissionSettlementCollaborators,
    private readonly usersReach = resolveUsersReach,
  ) {
    this.rateService = new CommissionRateService(repository, usersReach);
  }

  upsertPayeeRate(
    actor: CommissionActorContext,
    payeeUserId: unknown,
    body: RawRecord,
  ): Promise<UpsertPayeeCommissionRateResult> {
    return this.rateService.upsertPayeeRate(actor, payeeUserId, body);
  }

  async listCurrentRates(actor: CommissionActorContext): Promise<CommissionPayeeRateRecord[]> {
    // usuario-alvo=comissao-taxas
    return this.rateService.listCurrentRates(actor, await this.readablePayeeIds(actor));
  }

  private async readablePayeeIds(actor: CommissionActorContext): Promise<readonly string[] | undefined> {
    const userIds = await this.repository.listTenantUserIds(actor.tenantId);
    const { actorScope, scopeOf } = await this.usersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds });
    return actorScope.organizationWide ? undefined : userIds.filter((id) =>
      canReadUserTarget(actorScope, scopeOf(id), isSamePerson(actor.userId, id)),
    );
  }

  listPayeeRateHistory(actor: CommissionActorContext, payeeUserId: unknown): Promise<CommissionPayeeRateRecord[]> {
    return this.rateService.listPayeeHistory(actor, payeeUserId);
  }

  getMyRate(actor: CommissionActorContext): Promise<CommissionPayeeRateRecord | null> {
    return this.rateService.getMyRate(actor);
  }

  async reconcileCommissions(actor: CommissionActorContext): Promise<CommissionReconcileCounts> {
    // usuario-alvo=comissao-reconciliar
    const { actorScope } = await this.usersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [] });
    if (!actorScope.organizationWide) {
      throw new CommissionError(403, "FORBIDDEN", "organization_scope_required", "Esta ação exige visão da organização.");
    }
    return reconcileTenantCommissionsWithRepository(this.repository, actor.tenantId);
  }

  async listPolicies(actor: CommissionActorContext, query: RawRecord): Promise<ListResult<CommissionPolicy>> {
    const reach = await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId });
    return this.repository.listPolicies({
      tenantId: actor.tenantId,
      allowedYardIds: reach.organizationWide ? undefined : [...reach.yardIds],
      duplicatesOnly: parseBoolean(query.duplicates, false),
      incompleteOnly: parseBoolean(query.incomplete, false),
      status: query.status ? parsePolicyStatus(query.status) : undefined,
      vertical: optionalString(query.vertical, 80),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async createPolicy(actor: CommissionActorContext, body: RawRecord): Promise<CommissionPolicy> {
    const scope = optionalString(body.scope, 80);
    const rules = parsePolicyRules(body.rules);
    if (isReservedPolicyInput({ scope: scope ?? "", rules })) {
      throw new CommissionError(422, "COMMISSION_POLICY_RESERVED", "reserved_scope", "The engine scope and engine_* rule types are reserved for the commission engine.");
    }
    if ((scope !== "tenant" && scope !== "yard") || (scope === "yard" && !body.yardId && !body.yard_id)) {
      throw new CommissionError(422, "COMMISSION_INVALID", "policy_scope_incomplete", "Informe empresa ou pátio para a política.");
    }
    const reach = await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId });
    if (scope === "tenant" && !reach.organizationWide) {
      throw new CommissionError(404, "COMMISSION_NOT_FOUND", "policy_scope_not_found", "Escopo não encontrado.");
    }
    const yardId = scope === "yard" ? parseRequiredUuid(body.yardId ?? body.yard_id, "yardId").toLowerCase() : undefined;
    if (yardId && (!canAccessRequiredYard(reach, yardId) ||
      !(await this.repository.policyYardExists(actor.tenantId, yardId)))) {
      throw new CommissionError(404, "COMMISSION_NOT_FOUND", "policy_yard_not_found", "Pátio não encontrado.");
    }
    const vertical = optionalString(body.vertical, 80);
    if (!vertical) throw new CommissionError(422, "COMMISSION_INVALID", "policy_vertical_required", "Informe a vertical da política.");
    const effectiveFrom = parseOptionalDate(body.effectiveFrom ?? body.effective_from, "effectiveFrom");
    if (!effectiveFrom) throw new CommissionError(422, "COMMISSION_INVALID", "policy_vigency_required", "Informe o início da vigência da política.");
    const effectiveTo = parseOptionalDate(body.effectiveTo ?? body.effective_to, "effectiveTo");

    if (effectiveTo && effectiveTo < effectiveFrom) {
      throw new CommissionError(400, "COMMISSION_INVALID", "invalid_effective_range", "effectiveTo must be after effectiveFrom.");
    }

    const input: CreateCommissionPolicyInput = {
      tenantId: actor.tenantId,
      name: assertNonEmptyString(body.name, "name", 120),
      scope,
      yardId,
      vertical,
      status: parsePolicyStatus(body.status),
      effectiveFrom,
      effectiveTo,
      version: parsePositiveInteger(body.version, "version", 1),
      createdBy: actor.userId,
      rules,
    };

    assertCreationRequirements("commissionPolicy", { name: input.name, scope, vertical, effective_from: effectiveFrom });

    if (input.status !== "archived" && await this.repository.activePolicyNameExists(actor.tenantId, input.name)) {
      throw new CommissionError(409, "COMMISSION_CONFLICT", "policy_name_exists", "Já existe uma política com este nome.");
    }
    return this.repository.createPolicy(input, { requireUniqueActiveName: true });
  }

  async listBasisEvents(actor: CommissionActorContext, query: RawRecord): Promise<ListResult<CommissionBasisEvent>> {
    // usuario-alvo=comissao-base
    return this.repository.listBasisEvents({
      tenantId: actor.tenantId,
      allowedPayeeIds: await this.readablePayeeIds(actor),
      sourceType: optionalString(query.sourceType ?? query.source_type, 80),
      sourceId: optionalString(query.sourceId ?? query.source_id, 120),
      status: query.status ? parseBasisEventStatus(query.status) : undefined,
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  createBasisEvent(actor: CommissionActorContext, body: RawRecord): Promise<CommissionBasisEvent> {
    const input = {
      tenantId: actor.tenantId,
      sourceType: assertNonEmptyString(body.sourceType ?? body.source_type, "sourceType", 80),
      sourceId: assertNonEmptyString(body.sourceId ?? body.source_id, "sourceId", 120),
      sourceEventName: assertNonEmptyString(body.sourceEventName ?? body.source_event_name, "sourceEventName", 120),
      idempotencyKey: assertNonEmptyString(body.idempotencyKey ?? body.idempotency_key, "idempotencyKey", 160),
      payload: sanitizeJsonRecord(body.payload ?? {}),
      occurredAt: parseOptionalDate(body.occurredAt ?? body.occurred_at, "occurredAt") ?? new Date(),
      status: parseBasisEventStatus(body.status),
      policyId: parseOptionalUuid(body.policyId ?? body.policy_id, "policyId"),
    };

    if (isReservedBasisEventInput(input)) {
      throw new CommissionError(
        422,
        "COMMISSION_BASIS_EVENT_RESERVED",
        "reserved_key",
        "The engine: key prefix and engine. event prefix are reserved for the commission engine.",
      );
    }

    return this.repository.createBasisEvent(input);
  }

  async listCalculations(actor: CommissionActorContext, query: RawRecord): Promise<ListResult<CommissionCalculation>> {
    const { from, to } = parseDateRange(query.from, query.to);

    // usuario-alvo=comissao-calculos
    return this.repository.listCalculations({
      tenantId: actor.tenantId,
      allowedPayeeIds: await this.readablePayeeIds(actor),
      status: parseCalculationStatus(query.status),
      payeeId: parseOptionalUuid(query.payeeId ?? query.payee_id, "payeeId"),
      bucket: parseOptionalBucket(query.bucket),
      serviceCatalogId: parseOptionalUuid(
        query.serviceCatalogId ?? query.service_catalog_id,
        "serviceCatalogId",
      ),
      month: parseOptionalMonth(query.month),
      from,
      to,
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  // R8.2 — drill-down do próprio ator (requer commissions:read_own). payeeId FIXADO no
  // servidor; qualquer payee_id vindo do cliente é IGNORADO. Reusa o mesmo enriquecimento
  // (sourceType/sourceId) do listCalculations.
  listMyCalculations(actor: CommissionActorContext, query: RawRecord): Promise<ListResult<CommissionCalculation>> {
    const { from, to } = parseDateRange(query.from, query.to);

    return this.repository.listCalculations({
      tenantId: actor.tenantId,
      status: parseCalculationStatus(query.status),
      payeeId: actor.userId,
      bucket: parseOptionalBucket(query.bucket),
      serviceCatalogId: parseOptionalUuid(
        query.serviceCatalogId ?? query.service_catalog_id,
        "serviceCatalogId",
      ),
      month: parseOptionalMonth(query.month),
      from,
      to,
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async getOverview(actor: CommissionActorContext, query: RawRecord): Promise<CommissionOverviewResult> {
    const { from, to } = parseDateRange(query.from, query.to);
    // usuario-alvo=comissao-visao-geral
    return this.repository.getOverview({
      tenantId: actor.tenantId,
      allowedPayeeIds: await this.readablePayeeIds(actor),
      from,
      to,
    });
  }

  async listPayees(actor: CommissionActorContext, query: RawRecord): Promise<ListResult<CommissionPayeeRow>> {
    const { from, to } = parseDateRange(query.from, query.to);
    // usuario-alvo=comissao-beneficiarios
    return this.repository.listPayees({
      tenantId: actor.tenantId,
      allowedPayeeIds: await this.readablePayeeIds(actor),
      from,
      to,
      bucket: parseOptionalBucket(query.bucket),
      serviceCatalogId: parseOptionalUuid(
        query.serviceCatalogId ?? query.service_catalog_id,
        "serviceCatalogId",
      ),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async getPayeeOverview(
    actor: CommissionActorContext,
    userIdParam: unknown,
    query: RawRecord,
  ): Promise<CommissionPayeeOverviewResult> {
    const payeeUserId = parseRequiredUuid(userIdParam, "userId");
    const months = parseOverviewMonths(query.months);
    // usuario-alvo=comissao-visao
    const { actorScope, scopeOf } = await this.usersReach({
      tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [payeeUserId],
    });
    const result = canReadUserTarget(actorScope, scopeOf(payeeUserId), isSamePerson(actor.userId, payeeUserId))
      ? await this.repository.getPayeeOverview({ tenantId: actor.tenantId, payeeUserId, months, isMine: false })
      : null;
    if (!result) {
      throw new CommissionError(
        404,
        "COMMISSION_PAYEE_NOT_FOUND",
        "payee_not_found",
        "Payee user was not found in this organization.",
      );
    }
    return result;
  }

  async getMyOverview(actor: CommissionActorContext, query: RawRecord): Promise<CommissionPayeeOverviewResult> {
    const months = parseOverviewMonths(query.months);
    // B-COMISSAO:favorecido-do-ator — M10: em /mine/overview, o favorecido é fixado no usuário logado; qualquer payeeId/payee_id da query é ignorado.
    const payeeUserId = actor.userId;
    const result = await this.repository.getPayeeOverview({
      tenantId: actor.tenantId,
      payeeUserId,
      months,
      isMine: true,
    });
    return result!;
  }

  // R8.1 — extrato agregado por payee na janela (requer commissions:read).
  async summarizeStatements(actor: CommissionActorContext, query: RawRecord): Promise<CommissionSummaryResult> {
    const { from, to } = parseDateRange(query.from, query.to);
    const payeeId = parseOptionalUuid(query.payeeId ?? query.payee_id, "payeeId");
    // usuario-alvo=comissao-resumo
    const summary = await this.repository.summarizeCalculationsByPayee({
      tenantId: actor.tenantId,
      allowedPayeeIds: await this.readablePayeeIds(actor),
      payeeId,
      from,
      to,
    });

    return { ...summary, from, to };
  }

  // R8.2 — extrato do próprio ator (requer commissions:read_own). payeeId FIXADO no servidor;
  // qualquer payee_id vindo do cliente é IGNORADO.
  async summarizeMyStatements(actor: CommissionActorContext, query: RawRecord): Promise<CommissionSummaryResult> {
    const { from, to } = parseDateRange(query.from, query.to);
    const summary = await this.repository.summarizeCalculationsByPayee({
      tenantId: actor.tenantId,
      payeeId: actor.userId,
      from,
      to,
    });

    return { ...summary, from, to };
  }

  async listStatements(actor: CommissionActorContext, query: RawRecord): Promise<ListResult<CommissionStatement>> {
    // usuario-alvo=comissao-extratos
    return this.repository.listStatements({
      tenantId: actor.tenantId,
      allowedPayeeIds: await this.readablePayeeIds(actor),
      status: parseStatementStatus(query.status),
      payeeId: parseOptionalUuid(query.payeeId ?? query.payee_id, "payeeId"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  // Ω4C PR-10 (D-Ω4C-REM-SETTLE-RAIL, RN-REM-02/03/04/05/06) — liquidação em lote das linhas de remuneração
  // JÁ EXISTENTES. PARADA HONESTA: PR-10 NÃO computa/fabrica percentual — o valor de cada linha É
  // `CommissionCalculation.amount` (NUNCA a tarifa de venda). Para cada calculation:
  //   (1) carrega tenant-scoped (404 cross-tenant); já liquidada → skip idempotente (`already_settled`);
  //       amount ≤ 0 (arredondado a 2 casas) → skip (`skipped_zero`, sem crédito vazio);
  //   (2) mapeia payee(User) → operator_profile (sem perfil → 422 payee_not_a_professional);
  //   (3) CREDITA no extrato via o rail PR-07 (createForSource: remuneration/credit/remuneration, amount
  //       travado, installmentTotal=1, idempotente por (remuneration, calculationId)) — service→service, NÃO
  //       exige `professional_statements:create` do ator (não-amplificador);
  //   (4) marca settled_at=now, settlement_ref=<group_id do extrato>.
  // Invariante REM-03 (liquidar 2× NÃO duplica o crédito): dupla-guarda = source-idempotency do extrato +
  // guarda `settled_at`.
  async settleCalculations(actor: CommissionActorContext, body: RawRecord): Promise<SettleCalculationsResult> {
    const calculationIds = parseCalculationIds(body.calculationIds ?? body.calculation_ids);
    const settlementDate = parseSettlementDate(body.settlementDate ?? body.settlement_date);
    const description = optionalString(body.description, 200);
    // O que a pessoa conferiu na tela. Opcionais: pedido sem eles segue sem esta conferência.
    const expected = {
      payeeId: parseOptionalUuid(body.payeeId ?? body.payee_id, "payeeId"),
      ...parseDateRange(body.from, body.to),
    };

    // Passo 1 (antes de qualquer escrita — Emenda 1 §E1.4): carrega os cálculos pedidos e confere que todos
    // pertencem à organização (qualquer id ausente -> 404 calculation_not_found). Agrupa os ids por payee_id.
    const calculations = await this.repository.findCalculationsByIds(actor.tenantId, calculationIds);
    const byId = new Map(calculations.map((calculation) => [calculation.id, calculation]));

    // usuario-alvo=comissao-liquidar
    // A invisibilidade prevalece sobre a recusa de gestão e sobre os filtros da seleção.
    const userIds = [...new Set(calculations.flatMap(row => row.payeeId ? [row.payeeId] : []))];
    const { actorScope, scopeOf } = await this.usersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds });
    let denied = false;
    for (const id of userIds) {
      const target = scopeOf(id);
      const same = isSamePerson(actor.userId, id);
      if (!canReadUserTarget(actorScope, target, same)) throw calculationNotFoundError();
      if (!canManageUserTarget(actorScope, target, same)) denied = true;
    }
    if (denied) throw new CommissionError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");

    const lineById = new Map<string, SettlementLineResult>();
    const idsByPayee = new Map<string, string[]>();

    for (const calculationId of calculationIds) {
      const calculation = byId.get(calculationId);
      if (!calculation) {
        throw calculationNotFoundError();
      }
      if (expected.payeeId && calculation.payeeId !== expected.payeeId) throw settlementSelectionChangedError();
      if (isOutsideRange(calculation.createdAt, expected)) throw settlementSelectionChangedError();
      if (!calculation.payeeId) {
        if (classifyCalculationKey(calculation.idempotencyKey) !== "commission") {
          lineById.set(calculationId, { calculationId, outcome: "not_commission" });
          continue;
        }
        if (calculation.settledAt) {
          lineById.set(calculationId, {
            calculationId,
            outcome: "already_settled",
            statementGroupId: calculation.settlementRef,
          });
          continue;
        }
        if (calculation.status !== "approved") {
          lineById.set(calculationId, { calculationId, outcome: "not_released" });
          continue;
        }
        if (BigInt(calculation.amountCents || "0") <= 0n) {
          lineById.set(calculationId, { calculationId, outcome: "skipped_zero" });
          continue;
        }
        throw payeeNotAProfessionalError();
      }
      const group = idsByPayee.get(calculation.payeeId) ?? [];
      group.push(calculationId);
      idsByPayee.set(calculation.payeeId, group);
    }

    let settledCount = 0;
    let settledTotalCents = 0n;
    const payees: SettlementPayeeResult[] = [];

    // Cada guincheiro é pago na sua própria transação: confere TODOS os perfis antes de abrir a primeira, senão a falta de um
    // recusaria o pedido com os anteriores já pagos. Só leitura, sem trava: a ordem de travas do passo 2 não muda.
    await this.repository.runCommissionUnit(actor.tenantId, async (unit) => {
      for (const payeeUserId of idsByPayee.keys()) {
        if (!(await unit.findOperatorProfileIdByUser(actor.tenantId, payeeUserId))) throw payeeNotAProfessionalError();
      }
    });

    // Passo 2 (por guincheiro, numa única transação com RLS da organização — Emenda 1 §E1.4):
    for (const [payeeUserId, payeeCalcIds] of idsByPayee.entries()) {
      const payeeOutcome = await this.repository.runCommissionUnit(actor.tenantId, async (unit) => {
        // 2.1. Trava o perfil do guincheiro (lockCommissionPayee). Sem perfil -> 422 payee_not_a_professional.
        const payeeLocked = await unit.lockCommissionPayee(actor.tenantId, payeeUserId); // B-COMISSAO:liquida-trava-guincheiro
        const operatorProfileId = payeeLocked
          ? await unit.findOperatorProfileIdByUser(actor.tenantId, payeeUserId)
          : undefined;
        if (!payeeLocked || !operatorProfileId) {
          throw payeeNotAProfessionalError();
        }

        // 2.2. Trava em ordem crescente de work_order_id todas as OS envolvidas neste grupo.
        const initialWorkOrderIds = new Set<string>();
        for (const calcId of payeeCalcIds) {
          const initialCalc = byId.get(calcId);
          const woId = initialCalc ? extractWorkOrderIdFromCalculation(initialCalc) : undefined;
          if (woId) {
            initialWorkOrderIds.add(woId);
          }
        }
        for (const workOrderId of [...initialWorkOrderIds].sort()) {
          await unit.lockAndReadWorkOrderForCommission(actor.tenantId, workOrderId); // B-COMISSAO:trava-os-liquidacao
        }

        // 2.3. Trava em ordem crescente de calculation_id as linhas de commission_calculations do grupo.
        const lockedCalculations = await unit.lockAndReadCalculationsByIds(actor.tenantId, payeeCalcIds);
        const lockedById = new Map(lockedCalculations.map((c) => [c.id, c]));

        const payeeLines: SettlementLineResult[] = [];
        let payeeSettledCount = 0;
        let payeeNetCents = 0n;

        // 2.4. Sob os cadeados, reconfere cada cálculo.
        for (const calculationId of payeeCalcIds) {
          const calculation = lockedById.get(calculationId);
          if (!calculation) {
            throw calculationNotFoundError();
          }

          // (0) Classe (Emenda 1.4 §A.3 / P-KIND): só paga linha de classe COMISSÃO.
          // B-COMISSAO:liquida-so-comissao
          if (classifyCalculationKey(calculation.idempotencyKey) !== "commission") {
            payeeLines.push({ calculationId, outcome: "not_commission" });
            continue;
          }

          // (a) Já liquidado -> skip idempotente.
          if (calculation.settledAt) {
            payeeLines.push({
              calculationId,
              outcome: "already_settled",
              statementGroupId: calculation.settlementRef,
            });
            continue;
          }

          // (b) Situação !== 'approved' -> not_released (M15).
          // B-COMISSAO:so-liberada-paga
          if (calculation.status !== "approved") {
            payeeLines.push({ calculationId, outcome: "not_released" });
            continue;
          }

          // (c1) Gate de cancelamento !== 'eligible' -> blocked (M16).
          // B-COMISSAO:segundo-gate
          const eligibility = await unit.evaluateCalculationWorkOrderEligibility(actor.tenantId, calculation);
          if (eligibility !== "eligible") {
            payeeLines.push({ calculationId, outcome: "blocked" });
            continue;
          }

          // (c2) Para cálculo do motor (engine:calc:%), relê itens financeiros ativos da OS sob o cadeado (M30).
          // B-COMISSAO:rele-base
          if (await isCalculationBaseStale(unit, actor.tenantId, calculation)) {
            payeeLines.push({ calculationId, outcome: "stale_base" });
            continue;
          }

          // (c3) Valor <= 0 -> skipped_zero.
          const creditCents = BigInt(calculation.amountCents || "0");
          if (creditCents <= 0n) {
            payeeLines.push({ calculationId, outcome: "skipped_zero" });
            continue;
          }
          const creditAmount = Number(creditCents) / 100;

          // (d) Lança o crédito no extrato NA MESMA TRANSAÇÃO da unidade (M31).
          // B-COMISSAO:extrato-na-unidade
          const { groupId } = await unit.postStatementCreditInUnit(actor, {
            operatorProfileId,
            sourceId: calculationId,
            amount: creditAmount,
            firstDueDate: settlementDate,
            description,
          });

          // (e) Marca o cálculo liquidado exigindo status='approved', settled_at IS NULL e classe 'commission' (M28).
          const marked = await unit.markCommissionSettled(actor.tenantId, calculationId, new Date(), groupId);
          if (!marked) {
            throw new CommissionError(
              409,
              "COMMISSION_SETTLEMENT_CONFLICT",
              "calculation_state_changed",
              "Commission calculation state changed concurrently during settlement.",
            );
          }

          payeeLines.push({
            calculationId,
            outcome: "settled",
            statementGroupId: groupId,
            operatorProfileId,
          });
          payeeSettledCount += 1;
          payeeNetCents += creditCents;
        }

        return {
          payeeId: payeeUserId,
          netCents: payeeNetCents.toString(),
          lines: payeeLines,
          settledCount: payeeSettledCount,
          settledCents: payeeNetCents,
        };
      });

      for (const line of payeeOutcome.lines) {
        lineById.set(line.calculationId, line);
      }
      settledCount += payeeOutcome.settledCount;
      settledTotalCents += payeeOutcome.settledCents;
      payees.push({
        payeeId: payeeOutcome.payeeId,
        netCents: payeeOutcome.netCents,
        lines: payeeOutcome.lines,
      });
    }

    const lines = calculationIds.map((id) => lineById.get(id)!);
    const settledTotal = Number(settledTotalCents) / 100;
    return {
      lines,
      settledCount,
      settledTotal,
      settledTotalCents: settledTotalCents.toString(),
      payees,
      settlementDate,
    };
  }
}

function extractWorkOrderIdFromCalculation(calculation: CommissionCalculation): string | undefined {
  if (calculation.sourceType && isWorkOrderSourceType(calculation.sourceType) && calculation.sourceId) {
    return calculation.sourceId;
  }
  if (
    typeof calculation.calculationSnapshot.workOrderId === "string" &&
    calculation.calculationSnapshot.workOrderId.length > 0
  ) {
    return calculation.calculationSnapshot.workOrderId;
  }
  return undefined;
}

async function isCalculationBaseStale(
  unit: CommissionUnit,
  tenantId: string,
  calculation: CommissionCalculation,
): Promise<boolean> {
  if (!calculation.idempotencyKey.startsWith("engine:calc:")) {
    return false;
  }
  const workOrderId = extractWorkOrderIdFromCalculation(calculation);
  if (!workOrderId) {
    return false;
  }
  const snapBaseRaw = calculation.calculationSnapshot.baseCents;
  const snapBaseCents =
    typeof snapBaseRaw === "number" && Number.isFinite(snapBaseRaw)
      ? BigInt(Math.round(snapBaseRaw))
      : typeof snapBaseRaw === "string" && /^\d+$/.test(snapBaseRaw)
        ? BigInt(snapBaseRaw)
        : null;
  if (snapBaseCents === null) {
    return false;
  }
  const items = await unit.listActiveWorkOrderFinancialItems(tenantId, workOrderId);
  let currentBaseCents = 0n;
  for (const item of items) {
    currentBaseCents += decimalTextToCents(item.totalAmountText);
  }
  return currentBaseCents !== snapBaseCents;
}

// 404 — calculation não encontrada no tenant (isolamento cross-tenant).
function calculationNotFoundError(): CommissionError {
  return new CommissionError(
    404,
    "COMMISSION_NOT_FOUND",
    "calculation_not_found",
    "Commission calculation was not found for this tenant.",
  );
}

// 409 — alguma linha não é do profissional ou do período conferidos. O pedido inteiro é recusado antes de qualquer escrita.
function settlementSelectionChangedError(): CommissionError {
  return new CommissionError(
    409,
    "COMMISSION_SETTLEMENT_CONFLICT",
    "settlement_selection_changed",
    "At least one commission calculation does not belong to the reviewed payee or period. Nothing was settled.",
  );
}

// 422 — o payee (User) não é um profissional de campo (sem operator_profile). Não credita folha inexistente.
function payeeNotAProfessionalError(): CommissionError {
  return new CommissionError(
    422,
    "COMMISSION_SETTLEMENT_INVALID",
    "payee_not_a_professional",
    "The commission payee is not a field professional (no operator profile) and cannot be settled to a statement.",
  );
}

// D-Ω4C-REM-SETTLE-RAIL — seam de colaboradores memory (forward, sem ciclo). O CRÉDITO é TIPADO e FIXADO
// (remuneration/credit/remuneration; amount travado; single-profissional; installmentTotal=1). O
// createForSource re-valida por allowlist e é idempotente por origem. NÃO exige `professional_statements:create`
// (efeito service→service). Resolve payee(User) → operator_profile pela unique (tenant_id, user_id).
function createMemorySettlementCollaborators(): CommissionSettlementCollaborators {
  return {
    postStatementCredit: async (actor, input) => {
      const entries = await createMemoryProfessionalStatementService().createForSource(actor, {
        operatorProfileId: input.operatorProfileId,
        entryType: "remuneration",
        direction: "credit",
        sourceType: "remuneration",
        sourceId: input.sourceId,
        amount: input.amount,
        installmentTotal: 1,
        firstDueDate: input.firstDueDate,
        description: input.description,
      });
      const groupId = entries[0]?.groupId;
      if (!groupId) {
        throw new CommissionError(
          500,
          "COMMISSION_SETTLEMENT_FAILED",
          "statement_credit_failed",
          "The professional statement credit could not be posted.",
        );
      }
      return { groupId };
    },
    resolveOperatorProfileByUser: async (tenantId, userId) => {
      const profile = await getMemoryOperatorProfileRepositoryForTests().findByUserId(tenantId, userId);
      return profile ? { operatorProfileId: profile.id } : undefined;
    },
  };
}

const memoryRepository = new InMemoryCommissionRepository();
let defaultServicePromise: Promise<CommissionService> | undefined;

export function createMemoryCommissionService(): CommissionService {
  return new CommissionService(memoryRepository, createMemorySettlementCollaborators());
}

export function getMemoryCommissionRepositoryForTests(): InMemoryCommissionRepository {
  return memoryRepository;
}

// WS-SCALE-COMISSAO — expõe o dublê do estado de cancelamento da OS para os testes semearem OS
// canceladas e provarem a supressão (`ineligible`) / hold (`pending_review`) do basis event.
export function getMemoryWorkOrderCancellationGateForTests(): InMemoryCommissionRepository["workOrderGate"] {
  return memoryRepository.workOrderGate;
}

export async function createDefaultCommissionService(): Promise<CommissionService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryCommissionService();
  }

  defaultServicePromise ??= createPrismaCommissionService();

  return defaultServicePromise;
}

export function resetCommissionRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaCommissionService(): Promise<CommissionService> {
  const { createPrismaCommissionRepository } = await import("./commission-prisma.repository.js");
  const [repository, collaborators] = await Promise.all([
    createPrismaCommissionRepository(),
    createPrismaSettlementCollaborators(),
  ]);

  return new CommissionService(repository, collaborators);
}

// D-Ω4C-REM-SETTLE-RAIL — seam de colaboradores Prisma. Reusa os serviços default (RLS) do extrato e de
// operator-profiles — forward (commissions → professional-statements / operator-profiles), sem ciclo.
async function createPrismaSettlementCollaborators(): Promise<CommissionSettlementCollaborators> {
  const [{ createDefaultProfessionalStatementService }, { createDefaultOperatorProfileService }] = await Promise.all([
    import("../professional-statements/professional-statement.service.js"),
    import("../operator-profiles/operator-profile.service.js"),
  ]);
  const [statementService, operatorProfileService] = await Promise.all([
    createDefaultProfessionalStatementService(),
    createDefaultOperatorProfileService(),
  ]);

  return {
    postStatementCredit: async (actor, input) => {
      const entries = await statementService.createForSource(actor, {
        operatorProfileId: input.operatorProfileId,
        entryType: "remuneration",
        direction: "credit",
        sourceType: "remuneration",
        sourceId: input.sourceId,
        amount: input.amount,
        installmentTotal: 1,
        firstDueDate: input.firstDueDate,
        description: input.description,
      });
      const groupId = entries[0]?.groupId;
      if (!groupId) {
        throw new CommissionError(
          500,
          "COMMISSION_SETTLEMENT_FAILED",
          "statement_credit_failed",
          "The professional statement credit could not be posted.",
        );
      }
      return { groupId };
    },
    resolveOperatorProfileByUser: async (tenantId, userId) => {
      const profile = await operatorProfileService.findByUserId(tenantId, userId);
      return profile ? { operatorProfileId: profile.id } : undefined;
    },
  };
}

function parsePolicyRules(value: unknown): CreateCommissionPolicyInput["rules"] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new CommissionError(400, "COMMISSION_INVALID", "invalid_rules", "rules must be an array.");
  }

  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new CommissionError(400, "COMMISSION_INVALID", "invalid_rule", `rules[${index}] must be an object.`);
    }

    return {
      ruleType: assertNonEmptyString(item.ruleType ?? item.rule_type, `rules[${index}].ruleType`, 80),
      basisType: assertNonEmptyString(item.basisType ?? item.basis_type, `rules[${index}].basisType`, 80),
      rateType: assertNonEmptyString(item.rateType ?? item.rate_type, `rules[${index}].rateType`, 80),
      rateValue: parseNonNegativeNumber(item.rateValue ?? item.rate_value, `rules[${index}].rateValue`),
      conditions: sanitizeJsonRecord(item.conditions ?? {}),
      priority: parsePositiveInteger(item.priority, `rules[${index}].priority`, 100),
      active: parseBoolean(item.active, true),
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
