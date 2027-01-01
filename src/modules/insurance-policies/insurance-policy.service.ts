import { env } from "../../config/env.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { launchFleetCostScheduleInUnit, removeFleetCostScheduleInUnit } from "../fleet-finance/fleet-cost-link.js";
import type { FleetCost } from "../fleet-finance/fleet-cost.types.js";
import { isFleetPayableReviewPending } from "../fleet-finance/fleet-payable-review.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import { buildInstallmentPreview, centavosToAmount, installmentLabel } from "../financial-titles/financial-title.installments.js";
import { FinancialTitleError, type FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { createDefaultScheduledNotificationService } from "../notifications/scheduled-notification.service.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import { insurancePremiumCentavos, parseInsuranceScheduleInput } from "./insurance-installment-amounts.js";
import {
  InMemoryInsurancePolicyRepository,
  type InsurancePolicyRepository,
} from "./insurance-policy.repository.js";
import type {
  InsuranceActorContext,
  InsurancePolicy,
  ListInsurancePoliciesInput,
  UpdateInsurancePolicyInput,
} from "./insurance-policy.types.js";
import { DEFAULT_INSURANCE_STATUS, InsurancePolicyError } from "./insurance-policy.types.js";
import {
  assertVigenciaRange,
  parseInsuranceWriteStatus,
  parseLimit,
  parseNumeroApolice,
  parseOffset,
  parseOptionalCobertura,
  parseOptionalExpiringWithinDays,
  parseOptionalInsuranceWriteStatus,
  parseOptionalListStatus,
  parseOptionalNumeroApolice,
  parseOptionalSeguradora,
  parseOptionalSearch,
  parseOptionalUuid,
  parseOptionalValor,
  parseRequiredDate,
  parseRequiredUuid,
  parseSeguradora,
  parseValor,
  readOptionalBoolean,
} from "./insurance-policy.validators.js";

type RawRecord = Record<string, unknown>;

function requireCoverage(value: unknown): string {
  const coverage = parseOptionalCobertura(value);
  if (!coverage || !coverage.trim()) {
    throw new InsurancePolicyError(422, "INSURANCE_INVALID", "coverage_required", "Informe a cobertura da apólice.");
  }
  return coverage;
}

/** Valor presente no pedido (não undefined/null/vazio) — distingue "muda dado de cadastro" de "só muda a situação". */
function isProvidedValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/** Financeiro desligado: sem módulo não há contas da Frota; o cadastro segue o caminho simples. */
function isModuleNotEnabled(error: unknown): boolean {
  return (
    (error instanceof InsurancePolicyError || error instanceof FinancialTitleError) &&
    error.statusCode === 403 &&
    error.reason === "module_not_enabled"
  );
}

function requireInsuranceFinance(finance: FinancialUowContext | undefined): FinancialUowContext {
  if (!finance) throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
  return finance;
}

function policyNotFound(): InsurancePolicyError {
  return new InsurancePolicyError(404, "INSURANCE_NOT_FOUND", "not_found", "Insurance policy was not found.");
}

/**
 * O custo da apólice para a agenda (FleetCost): fato gerador = início da vigência; sem Financeiro aberto
 * naquele mês, a contabilização cai no mês aberto (postLateAt = agora) — o MESMO mecanismo do título único.
 * partyName = seguradora (a apólice não referencia fornecedor cadastrado); sem pátio (a conta é da
 * organização inteira, como o resto do seguro).
 */
function toFleetCost(policy: InsurancePolicy): FleetCost {
  return {
    sourceType: "insurance_policy",
    sourceId: policy.id,
    active: policy.status === "vigente" && policy.isActive,
    eligible: true,
    legacy: false,
    amount: policy.valor,
    partyName: policy.seguradora,
    incurredAt: policy.vigenciaInicio,
    postLateAt: new Date(),
    dueDate: policy.vigenciaInicio,
    description: `Seguro da frota — apólice ${policy.numeroApolice}`,
  };
}

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Ω4C PR-07 (D-Ω4C-SEG-EXPIRY-NOTIF) — payload do efeito de domínio que agenda a notificação de VENCIMENTO
 * da apólice. SEGURANÇA (a lição do PR-06): este payload NÃO carrega escolha de visibilidade — o seam FIXA
 * `visibility: 'private'` na fronteira do motor. Um portador de `insurance_policies:create` SEM
 * `notifications:create` JAMAIS dispara broadcast tenant-wide. O client_action_id é DETERMINÍSTICO
 * (`insurance-expiry:<policyId>`) → dedupe (reprocessar/editar devolve a definição existente).
 */
export type InsuranceExpiryNotificationInput = {
  readonly policyId: string;
  readonly vigenciaFim: Date;
  readonly numeroApolice: string;
};

/**
 * Tenant-scoped read used to enforce the REQUIRED `vehicle_id`. A cross-tenant /
 * missing id resolves to "not found" and is rejected as a 400 invalid reference.
 * `scheduleExpiryNotification` is the DOMAIN EFFECT (service→service) that registers the expiry reminder
 * via the notifications engine — it does NOT require `notifications:create` from the user.
 */
export type InsurancePolicyReferenceResolvers = {
  readonly resolveVehicle?: (actor: InsuranceActorContext, id: string) => Promise<boolean>;
  readonly scheduleExpiryNotification?: (
    actor: InsuranceActorContext,
    input: InsuranceExpiryNotificationInput,
  ) => Promise<void>;
  readonly payableReviewUnit?: <T>(
    actor: InsuranceActorContext,
    work: (policies: InsurancePolicyRepository, finance: FinancialUowContext, scope?: EffectiveUserAccessScope) => Promise<T>,
  ) => Promise<T>;
  /**
   * B-FROTA-INTERLIGADA F4-SEGURO — unidade financeira SEM a trava de alcance da conferência (a agenda é
   * ato da apólice, não da revisão em lote): apólice e contas na MESMA transação. Sem o módulo Financeiro
   * lança module_not_enabled (403) e o chamador decide o caminho simples. O alcance da pessoa vai junto,
   * lido sob trava na mesma transação: quem mexe em apólice com parcelas é conferido por ele.
   */
  readonly financeUnit?: <T>(
    actor: InsuranceActorContext,
    work: (policies: InsurancePolicyRepository, finance: FinancialUowContext, scope: EffectiveUserAccessScope | undefined) => Promise<T>,
  ) => Promise<T>;
};

/**
 * Alcance do dinheiro da apólice. A parcela nasce sem pátio: vale o que a viatura tinha no início da vigência ou, sem esse
 * registro, o de hoje. Viatura sem base é conta sem pátio: só quem vê a empresa inteira (D-DONO-2212-RODADA-5-FINANCEIRO, item 1).
 */
function policyMoneyReach(finance: FinancialUowContext, scope: EffectiveUserAccessScope | undefined, policy: InsurancePolicy) {
  let baseYard: Promise<string | undefined> | undefined;
  const readBaseYard = async () =>
    (await finance.vehicleBaseYardOn?.(policy.vehicleId, policy.vigenciaInicio)) ?? (await finance.vehicleBaseYardOn?.(policy.vehicleId, new Date()));
  const wholeCompany = !scope || scope.organizationWide;
  return {
    canLaunch: async () => wholeCompany || canSeeFinancialRow(scope, await (baseYard ??= readBaseYard())),
    /** Fora do alcance, a resposta é a de apólice inexistente. */
    assertTitle: async (title: FinancialTitle) => {
      if (wholeCompany) return;
      if (!canSeeFinancialRow(scope, title.yardId ?? (await (baseYard ??= readBaseYard())))) throw policyNotFound();
    },
  };
}

export class InsurancePolicyService {
  constructor(
    private readonly repository: InsurancePolicyRepository,
    private readonly references: InsurancePolicyReferenceResolvers = {},
  ) {}

  async listPayableReview(actor: InsuranceActorContext, query: RawRecord) {
    const run = this.references.payableReviewUnit;
    if (!run) throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    return run(actor, async (policies, finance, scope) => {
      const page = await policies.list({
        tenantId: actor.tenantId, visibleTo: actor.userId, storedStatus: "vigente", isActive: true,
        limit: parseLimit(query.limit), offset: parseOffset(query.offset),
      });
      const needsInstallmentSchedule = [];
      for (const policy of page.items) {
        const amountCents = Math.round(policy.valor * 100);
        if (amountCents <= 0 || !await isFleetPayableReviewPending(finance, actor.tenantId, "insurance_policy", policy.id)) continue;
        if (!await policyMoneyReach(finance, scope, policy).canLaunch()) continue;
        needsInstallmentSchedule.push({
          id: policy.id, sourceType: "insurance_policy", partyName: policy.seguradora, amountCents,
          coverageStartsAt: policy.vigenciaInicio.toISOString(), coverageEndsAt: policy.vigenciaFim.toISOString(),
        });
      }
      const nextOffset = page.offset + page.items.length;
      return { items: [], needsInstallmentSchedule, nextOffset: nextOffset < page.total ? nextOffset : null };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — AGENDA DE PARCELAS DO SEGURO.
  // A pessoa digita a 1ª data e a quantidade; o sistema SUGERE datas e valores (preview — nada grava);
  // ela CORRIGE antes de gravar (grade informada, soma exata ao centavo do prêmio); UMA conta a pagar
  // por parcela, UMA VEZ SÓ (índice por parcela + pré-checa na transação); parcela paga não muda;
  // cancelar o seguro cancela só as não pagas; mês fechado recusa sem gravar nada.
  // ---------------------------------------------------------------------------------------------

  /** Prévia da agenda (a tela não faz conta de dinheiro): datas e valores sugeridos, nada gravado. */
  async previewPayableSchedule(actor: InsuranceActorContext, insurancePolicyId: string, query: RawRecord) {
    const policy = await this.getEntity(actor, insurancePolicyId);
    const premiumCents = insurancePremiumCentavos(policy.valor);
    const grades = parseInsuranceScheduleInput(premiumCents, {
      first_due_date: query.first_due_date ?? query.firstDueDate,
      installment_count: query.installment_count ?? query.installmentCount,
      interval_months: query.interval_months ?? query.intervalMonths,
    });
    return buildInstallmentPreview(premiumCents, grades);
  }

  /** Lança a agenda: um título por parcela, uma vez só, tudo na mesma transação (conferência: veículo da apólice). */
  async launchPayableSchedule(actor: InsuranceActorContext, insurancePolicyId: string, body: RawRecord) {
    const run = this.references.payableReviewUnit;
    if (!run) throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    const policyId = parseRequiredUuid(insurancePolicyId, "insurancePolicyId");
    return run(actor, async (policies, finance, scope) => {
      const policy = await policies.findById(actor.tenantId, policyId, actor.userId);
      if (!policy || !await policyMoneyReach(finance, scope, policy).canLaunch()) throw policyNotFound();
      if (policy.status !== "vigente" || !policy.isActive) {
        throw new InsurancePolicyError(422, "INSURANCE_INVALID", "policy_not_scheduleable", "Só apólice vigente e ativa lança parcelas a pagar.");
      }
      const premiumCents = insurancePremiumCentavos(policy.valor);
      const grades = parseInsuranceScheduleInput(premiumCents, Array.isArray(body.installments) ? body.installments : body);
      const titles = await launchFleetCostScheduleInUnit(
        finance,
        { tenantId: actor.tenantId, userId: actor.userId },
        toFleetCost(policy),
        grades,
      );
      return { premiumCents, grades, titles };
    });
  }

  /** Relê a agenda ativa: parcelas em ordem com valor, vencimento e estado — o servidor calcula. */
  async listPayableSchedule(actor: InsuranceActorContext, insurancePolicyId: string) {
    const run = this.references.payableReviewUnit;
    if (!run) throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    const policyId = parseRequiredUuid(insurancePolicyId, "insurancePolicyId");
    return run(actor, async (policies, finance, scope) => {
      const policy = await policies.findById(actor.tenantId, policyId, actor.userId);
      if (!policy) throw policyNotFound();
      const page = await finance.titles.list({
        tenantId: actor.tenantId, sourceTypes: ["insurance_policy"], sourceId: policyId,
        direction: "payable", includeDeleted: false, limit: 100, offset: 0,
      });
      const reach = policyMoneyReach(finance, scope, policy);
      for (const title of page.items) await reach.assertTitle(title);
      const titles = [...page.items].sort(
        (left, right) => (left.sourceInstallment ?? 0) - (right.sourceInstallment ?? 0) || (left.id < right.id ? -1 : 1),
      );
      return {
        totalAmountCents: titles.reduce((sum, title) => sum + Math.round(title.amount * 100), 0),
        installments: titles.map((title) => ({
          titleId: title.id,
          number: title.sourceInstallment ?? null,
          label: title.sourceInstallment ? installmentLabel(title.sourceInstallment, titles.length) : null,
          dueDate: title.dueDate.toISOString(),
          amount: title.amount,
          paidAmount: title.paidAmount,
          status: title.status,
          competencia: title.competencia,
        })),
      };
    });
  }

  /** Lançamento de conta única: o mesmo alcance do lançamento da agenda; fora dele, a apólice é inexistente. */
  async assertPayableLaunch(actor: InsuranceActorContext, insurancePolicyId: string): Promise<void> {
    const run = this.references.payableReviewUnit;
    if (!run) throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    const policyId = parseRequiredUuid(insurancePolicyId, "insurancePolicyId");
    await run(actor, async (policies, finance, scope) => {
      const policy = await policies.findById(actor.tenantId, policyId, actor.userId);
      if (!policy || !await policyMoneyReach(finance, scope, policy).canLaunch()) throw policyNotFound();
    });
  }

  /** Conta ativa da apólice para o selo da tela; fora do alcance é igual a não ter conta. */
  async findPayable(actor: InsuranceActorContext, insurancePolicyId: string): Promise<FinancialTitle | undefined> {
    const run = this.references.payableReviewUnit;
    if (!run) return undefined;
    const policyId = parseRequiredUuid(insurancePolicyId, "insurancePolicyId");
    try {
      return await run(actor, async (policies, finance, scope) => {
        const policy = await policies.findById(actor.tenantId, policyId, actor.userId);
        if (!policy) throw policyNotFound();
        const title = await finance.titles.findActiveBySource(actor.tenantId, "insurance_policy", policyId, "payable");
        if (title) await policyMoneyReach(finance, scope, policy).assertTitle(title);
        return title;
      });
    } catch (error) {
      if (isModuleNotEnabled(error) || (error instanceof InsurancePolicyError && error.statusCode === 404)) return undefined;
      throw error;
    }
  }

  /** Porta RETIRAR: todas as parcelas não pagas, ou nenhuma; só pagas → 409 (não há o que retirar). */
  async removePayableSchedule(actor: InsuranceActorContext, insurancePolicyId: string): Promise<{ removed: FinancialTitle[]; kept: FinancialTitle[] }> {
    const run = this.references.payableReviewUnit;
    if (!run) throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    const policyId = parseRequiredUuid(insurancePolicyId, "insurancePolicyId");
    return run(actor, async (policies, finance, scope) => {
      const policy = await policies.findById(actor.tenantId, policyId, actor.userId);
      if (!policy) throw policyNotFound();
      return removeFleetCostScheduleInUnit(
        finance,
        { tenantId: actor.tenantId, userId: actor.userId },
        "insurance_policy",
        policyId,
        { requireRemoval: true, assertTitleAccess: policyMoneyReach(finance, scope, policy).assertTitle },
      );
    }).catch((error: unknown) => {
      // Fora do alcance de quem pede (conferido sob trava, como no lançamento): igual a inexistente.
      if (error instanceof FinancialTitleError && error.reason === "area_needs_whole_company") throw policyNotFound();
      throw error;
    });
  }

  async list(actor: InsuranceActorContext, query: RawRecord) {
    const now = new Date();
    const statusFilter = parseOptionalListStatus(query.status);
    const expiringWithinDays = parseOptionalExpiringWithinDays(query.expiring_within_days ?? query.expiringWithinDays);

    // R4.1 — the `status` filter understands the DERIVED `vencida`: it is
    // translated into stored-status + `vigencia_fim` bounds relative to `now`.
    let storedStatus: ListInsurancePoliciesInput["storedStatus"];
    let vigenciaFimGte: Date | undefined;
    let vigenciaFimLt: Date | undefined;
    let vigenciaFimLte: Date | undefined;

    if (statusFilter === "cancelada") {
      storedStatus = "cancelada";
    } else if (statusFilter === "vigente") {
      storedStatus = "vigente";
      vigenciaFimGte = now;
    } else if (statusFilter === "vencida") {
      storedStatus = "vigente";
      vigenciaFimLt = now;
    }

    // `expiring_within_days` = still-valid policies due within N days from now.
    if (expiringWithinDays !== undefined) {
      vigenciaFimLte = new Date(now.getTime() + expiringWithinDays * MILLIS_PER_DAY);
      vigenciaFimGte = vigenciaFimGte ?? now;
    }

    const input: ListInsurancePoliciesInput = {
      visibleTo: actor.userId,
      tenantId: actor.tenantId,
      vehicleId: parseOptionalUuid(query.vehicle_id ?? query.vehicleId, "vehicleId"),
      storedStatus,
      vigenciaFimGte,
      vigenciaFimLt,
      vigenciaFimLte,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.list(input);
  }

  async create(actor: InsuranceActorContext, body: RawRecord): Promise<InsurancePolicy> {
    const vehicleId = parseRequiredUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    await this.assertVehicleReference(actor, vehicleId);

    const vigenciaInicio = parseRequiredDate(body.vigencia_inicio ?? body.vigenciaInicio, "vigenciaInicio");
    const vigenciaFim = parseRequiredDate(body.vigencia_fim ?? body.vigenciaFim, "vigenciaFim");
    assertVigenciaRange(vigenciaInicio, vigenciaFim);

    // A policy always starts `vigente`; `vencida` is derived, and cancelling is
    // done later through PATCH (R4.1). Any body-supplied status is validated so
    // `vencida` is rejected (422) instead of being silently ignored.
    const status = parseOptionalInsuranceWriteStatus(body.status) ?? DEFAULT_INSURANCE_STATUS;

    const coverage = requireCoverage(body.cobertura);
    assertCreationRequirements("insurancePolicy", { coverage });

    const created = await this.repository.create({
      tenantId: actor.tenantId,
      vehicleId,
      seguradora: parseSeguradora(body.seguradora),
      numeroApolice: parseNumeroApolice(body.numero_apolice ?? body.numeroApolice),
      vigenciaInicio,
      vigenciaFim,
      valor: parseValor(body.valor),
      cobertura: coverage,
      status,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });

    // SEG-01 — o vencimento vira UMA notificação agendada PRIVADA (dedupe determinístico por client_action_id).
    await this.emitExpiryNotification(actor, created);

    return created;
  }

  async get(actor: InsuranceActorContext, insurancePolicyId: string): Promise<InsurancePolicy> {
    return this.getEntity(actor, insurancePolicyId);
  }

  async update(actor: InsuranceActorContext, insurancePolicyId: string, body: RawRecord): Promise<InsurancePolicy> {
    const current = await this.getEntity(actor, insurancePolicyId);

    // R4.1 — editable transitions are `vigente <-> cancelada` only; setting the
    // derived `vencida` is a 422 (handled inside parseInsuranceWriteStatus).
    const nextStatus =
      body.status === undefined || body.status === null || body.status === ""
        ? undefined
        : parseInsuranceWriteStatus(body.status);

    const vigenciaInicio = body.vigencia_inicio ?? body.vigenciaInicio;
    const vigenciaFim = body.vigencia_fim ?? body.vigenciaFim;
    const nextInicio =
      vigenciaInicio === undefined || vigenciaInicio === null || vigenciaInicio === ""
        ? undefined
        : parseRequiredDate(vigenciaInicio, "vigenciaInicio");
    const nextFim =
      vigenciaFim === undefined || vigenciaFim === null || vigenciaFim === ""
        ? undefined
        : parseRequiredDate(vigenciaFim, "vigenciaFim");

    if (nextInicio !== undefined || nextFim !== undefined) {
      assertVigenciaRange(nextInicio ?? current.vigenciaInicio, nextFim ?? current.vigenciaFim);
    }

    // D-DONO-2412 (falta de informação se cobre no CADASTRO; operação nunca é recusada por isso): pedido que
    // NÃO traz `cobertura` e só muda a situação (status/isActive) aceita a cobertura atual vazia — cancelar ou
    // desativar apólice antiga não é mais 422 coverage_required. Pedido que muda dado de cadastro (seguradora,
    // numero_apolice, vigência, valor) continua exigindo cobertura (do pedido ou a atual), e `cobertura` vazia
    // vinda no pedido segue 422. A criação não muda. Sem `cobertura` no pedido e sem mudança de cadastro, a
    // cobertura vai `undefined` ao repositório: o valor atual (inclusive vazio) é PRESERVADO.
    const mudaCadastro =
      isProvidedValue(body.seguradora) ||
      isProvidedValue(body.numero_apolice ?? body.numeroApolice) ||
      nextInicio !== undefined ||
      nextFim !== undefined ||
      isProvidedValue(body.valor);
    const coverage =
      body.cobertura !== undefined || mudaCadastro
        ? requireCoverage(body.cobertura === undefined ? current.cobertura : body.cobertura)
        : parseOptionalCobertura(current.cobertura);

    const input: UpdateInsurancePolicyInput = {
      visibleTo: actor.userId,
      tenantId: actor.tenantId,
      insurancePolicyId: parseRequiredUuid(insurancePolicyId, "insurancePolicyId"),
      seguradora: parseOptionalSeguradora(body.seguradora),
      numeroApolice: parseOptionalNumeroApolice(body.numero_apolice ?? body.numeroApolice),
      vigenciaInicio: nextInicio,
      vigenciaFim: nextFim,
      valor: parseOptionalValor(body.valor),
      cobertura: coverage,
      status: nextStatus,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    // B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — cancelar/desativar o seguro cancela
    // SÓ as parcelas não pagas (parcela paga não muda); mudar o valor com parcelas não pagas ativas é
    // recusado (a agenda deixaria de somar o prêmio) — tudo na MESMA transação: mês fechado ou conflito
    // recusa sem gravar nada. Sem o módulo Financeiro não há contas: o cadastro segue o caminho simples.
    const cancelsSchedule = nextStatus === "cancelada" || input.isActive === false;
    const changesValor = input.valor !== undefined && input.valor !== current.valor;
    let updated: InsurancePolicy | undefined;
    const unit = cancelsSchedule || changesValor ? this.references.financeUnit : undefined;
    if (unit) {
      try {
        updated = await unit(actor, async (policies, finance, scope) => {
          const page = await finance.titles.list({
            tenantId: actor.tenantId, sourceTypes: ["insurance_policy"], sourceId: current.id,
            direction: "payable", includeDeleted: false, limit: 100, offset: 0,
          });
          // A apólice tem de seguir visível na transação financeira; cada parcela passa também pelo alcance do dinheiro.
          if (!await policies.findById(actor.tenantId, current.id, actor.userId)) throw policyNotFound();
          const assertReach = policyMoneyReach(finance, scope, current).assertTitle;
          for (const title of page.items) await assertReach(title);
          if (changesValor) {
            if (page.items.some((title) => title.paidAmount <= 0 && title.abatementAmount <= 0)) {
              throw new InsurancePolicyError(409, "INSURANCE_CONFLICT", "fleet_cost_linked", "Retire as parcelas a pagar antes de mudar o valor da apólice.");
            }
          }
          const next = await policies.update(input);
          if (!next) throw policyNotFound();
          if (cancelsSchedule) {
            await removeFleetCostScheduleInUnit(
              finance, { tenantId: actor.tenantId, userId: actor.userId }, "insurance_policy", next.id, { requireRemoval: false, assertTitleAccess: assertReach },
            );
          }
          return next;
        });
      } catch (error) {
        if (!isModuleNotEnabled(error)) throw error;
      }
    }
    updated ??= await this.repository.update(input);

    if (!updated) {
      throw new InsurancePolicyError(404, "INSURANCE_NOT_FOUND", "not_found", "Insurance policy was not found.");
    }

    // SEG-01 — editar a apólice re-registra o vencimento (dedupe determinístico: reprocessar/editar devolve a
    // definição existente; a re-programação ao mudar `vigencia_fim` é parada honesta D-007 — o motor é INTOCADO).
    await this.emitExpiryNotification(actor, updated);

    return updated;
  }

  // D-Ω4C-SEG-EXPIRY-NOTIF — efeito de domínio: o `vigencia_fim` vira UMA ScheduledNotification. O seam FIXA a
  // visibilidade PRIVATE (a lição do PR-06); o contrato de seguro NÃO tem campo de visibilidade → sem escalada.
  private async emitExpiryNotification(actor: InsuranceActorContext, policy: InsurancePolicy): Promise<void> {
    const resolver = this.references.scheduleExpiryNotification;
    if (!resolver) return;
    await resolver(actor, {
      policyId: policy.id,
      vigenciaFim: policy.vigenciaFim,
      numeroApolice: policy.numeroApolice,
    });
  }

  /**
   * R4.3 (read-only helper, intentionally NOT wired into other modules) — true
   * when the vehicle has at least one active, stored-`vigente` policy that is
   * still valid (`vigencia_fim >= now`), i.e. an effective `vigente` policy.
   */
  async hasActivePolicy(actor: InsuranceActorContext, vehicleId: string, now: Date = new Date()): Promise<boolean> {
    const result = await this.repository.list({
      tenantId: actor.tenantId,
      vehicleId: parseRequiredUuid(vehicleId, "vehicleId"),
      storedStatus: "vigente",
      vigenciaFimGte: now,
      isActive: true,
      limit: 1,
      offset: 0,
    });

    return result.total > 0;
  }

  private async getEntity(actor: InsuranceActorContext, insurancePolicyId: string): Promise<InsurancePolicy> {
    const policy = await this.repository.findById(
      actor.tenantId,
      parseRequiredUuid(insurancePolicyId, "insurancePolicyId"),
      actor.userId,
    );

    if (!policy) {
      throw new InsurancePolicyError(404, "INSURANCE_NOT_FOUND", "not_found", "Insurance policy was not found.");
    }

    return policy;
  }

  private async assertVehicleReference(actor: InsuranceActorContext, vehicleId: string): Promise<void> {
    const resolver = this.references.resolveVehicle;
    const exists = resolver ? await resolver(actor, vehicleId) : false;

    if (!exists) {
      throw new InsurancePolicyError(
        400,
        "INSURANCE_INVALID",
        "invalid_vehicle_reference",
        "vehicleId does not reference a vehicle in this organization.",
      );
    }
  }
}

const memoryRepository = new InMemoryInsurancePolicyRepository();
let defaultServicePromise: Promise<InsurancePolicyService> | undefined;

export function createMemoryInsurancePolicyService(coreService: ICoreSaasService): InsurancePolicyService {
  return new InsurancePolicyService(memoryRepository, {
    ...createDefaultReferenceResolvers(),
    payableReviewUnit: async (actor, work) => {
      const { normalizeModuleKeys } = await import("../platform/platform-modules.service.js");
      const tenant = await coreService.getTenantForActor(actor.tenantId, actor.tenantId);
      if (!normalizeModuleKeys(tenant.modules).includes("finance")) {
        throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
      }
      const { createDefaultFinancialUnitOfWork } = await import("../financial-uow/index.js");
      const unit = await createDefaultFinancialUnitOfWork();
      return unit.run(actor.tenantId, async (finance) => work(
        memoryRepository, requireInsuranceFinance(finance), await finance.lockActorYardScope(actor.userId),
      ));
    },
    // F4-SEGURO — unidade sem a trava de alcance da conferência: a agenda é ato da apólice.
    financeUnit: async (actor, work) => {
      const { normalizeModuleKeys } = await import("../platform/platform-modules.service.js");
      const tenant = await coreService.getTenantForActor(actor.tenantId, actor.tenantId);
      if (!normalizeModuleKeys(tenant.modules).includes("finance")) {
        throw new InsurancePolicyError(403, "INSURANCE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
      }
      const { createDefaultFinancialUnitOfWork } = await import("../financial-uow/index.js");
      const unit = await createDefaultFinancialUnitOfWork();
      return unit.run(actor.tenantId, async (finance) => work(memoryRepository, finance, await finance.lockActorYardScope(actor.userId)));
    },
  });
}

export function getMemoryInsurancePolicyRepositoryForTests(): InMemoryInsurancePolicyRepository {
  return memoryRepository;
}

export async function createDefaultInsurancePolicyService(
  coreService: ICoreSaasService,
): Promise<InsurancePolicyService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryInsurancePolicyService(coreService);
  }

  defaultServicePromise ??= createPrismaInsurancePolicyService();

  return defaultServicePromise;
}

export function resetInsurancePolicyRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

/**
 * Returns the SAME repository the default service reads/writes: the shared
 * in-memory singleton in memory mode (so API-created policies are visible), or the
 * Prisma-backed repository in `prisma` mode. Used by the fleet-alerts orchestrator
 * to run the R4.2 insurance renewal producer without hand-rolling a repository.
 */
export async function createDefaultInsurancePolicyRepository(): Promise<InsurancePolicyRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return memoryRepository;
  }

  const { createPrismaInsurancePolicyRepository } = await import("./insurance-policy-prisma.repository.js");

  return createPrismaInsurancePolicyRepository();
}

async function createPrismaInsurancePolicyService(): Promise<InsurancePolicyService> {
  const { createPrismaInsurancePolicyRepository, PrismaInsurancePolicyRepository } = await import("./insurance-policy-prisma.repository.js");
  const { readFleetCostFinanceInTx } = await import("../fleet-finance/fleet-cost-unit.js");
  const { withTenantRls } = await import("../../database/rls.js");
  const { prisma } = await import("../../database/prisma.js");
  const repository = await createPrismaInsurancePolicyRepository();

  return new InsurancePolicyService(repository, {
    ...createDefaultReferenceResolvers(),
    payableReviewUnit: (actor, work) => withTenantRls(prisma, actor.tenantId, async (tx) => {
      const { finance, scope } = await readFleetCostFinanceInTx(tx, prisma, actor);
      return work(new PrismaInsurancePolicyRepository(tx), requireInsuranceFinance(finance), scope);
    }),
    // F4-SEGURO — unidade sem a trava de alcance da conferência: apólice e contas na MESMA transação.
    financeUnit: (actor, work) => withTenantRls(prisma, actor.tenantId, async (tx) => {
      const { finance, scope } = await readFleetCostFinanceInTx(tx, prisma, actor);
      if (!finance) throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
      return work(new PrismaInsurancePolicyRepository(tx), finance, scope);
    }),
  });
}

/**
 * Builds the tenant-scoped vehicle resolver over the vehicles default service
 * (shared singleton in memory mode). A cross-tenant or missing reference
 * resolves to `false`, surfacing as a 400 invalid_vehicle_reference.
 */
function createDefaultReferenceResolvers(): InsurancePolicyReferenceResolvers {
  return {
    resolveVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        // A viatura tem de estar no alcance de quem registra, como em multa, avaria e manutenção.
        await service.getVisible(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    // Efeito de domínio (service→service): cria a ScheduledNotification de vencimento via o motor PR-04. O ator
    // de seguro casa com ScheduledNotificationActorContext e é repassado direto — NÃO exige `notifications:create`
    // do usuário. `visibility: 'private'` é FIXADO aqui (a lição do PR-06): um portador de
    // `insurance_policies:create` SEM `notifications:create` jamais dispara broadcast tenant-wide. Disparo INLINE
    // se `vigencia_fim <= now`. client_action_id DETERMINÍSTICO → dedupe (reprocessar/editar não duplica).
    scheduleExpiryNotification: async (actor, input) => {
      const service = await createDefaultScheduledNotificationService();
      await service.create(actor, {
        title: "Vencimento de seguro",
        message: `A apólice ${input.numeroApolice} vence em ${input.vigenciaFim.toISOString()}.`,
        notify_at: input.vigenciaFim,
        visibility: "private",
        source_type: "insurance_policy",
        source_id: input.policyId,
        client_action_id: `insurance-expiry:${input.policyId}`,
      });
    },
  };
}
