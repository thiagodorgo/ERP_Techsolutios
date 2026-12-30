// B-LEG-M01-01b — saída judicial dedicada (irmã de exitToOtherDestination, NÃO uma flag no consume padrão de
// release). O débito é apurado pelo servidor (chargeState + getPublicSummary, read-only do ledger M03); a
// quitação é DISPENSADA, a apuração NÃO. Guardas que sobrevivem (EM-3b): chargesMissing, noChargesPosted,
// authorityMissing/recipientMissing (parse da ordem/oficial) + debtCalculated (não zero). Caem
// reconciliationPending, debtsUnsettled, requirementUnmet. O snapshot reduzido (SEM overAccruedDailyIds) vai
// no ato. T35/EF-2: acumulo as diárias vencidas até a hora do registro (accrue) antes do estado — NÃO quito nem sigo
// o consume padrão de release. A transação única (ato+status+evento+vaga+freeze+termo) é do repositório.
import { centsToMoney } from "../charging/charge.validators.js";
import type { AccrueProcessResult, ReleaseChargeState } from "../charging/charge.types.js";
import { isLegacyPaidInFull } from "../release/release-legacy-billed-period.js";
import { judicialDebtSnapshot } from "./impound-exit-authorization.js";
import type { ImpoundRepository } from "./impound.repository.js";
import {
  ImpoundError,
  assertJudicialExitOrigin,
  type ImpoundActorContext,
  type ImpoundProcess,
  type ImpoundProcessExitResult,
  type JudicialExitInput,
} from "./impound.types.js";
import { parseJudicialExitBody } from "./impound.validators.js";

// Port read-only do estado do ledger (mesma forma do ReleaseChargeStatePort de release.service; o dono é o
// charging). Injetado no runtime; testável por DI. NÃO altera cobrança/quitação.
export type JudicialExitChargeStatePort = (tenantId: string, processId: string, now: Date) => Promise<ReleaseChargeState | undefined>;
// Port read-only do saldo ABERTO (getPublicSummary: Σ líquido das exigíveis não quitadas, clamp global, centavo
// exato). É o debt_open_amount do ato — nunca um valor do corpo.
export type JudicialExitOpenDebtPort = (tenantId: string, processId: string) => Promise<{ totalDueCents: number }>;
// B-SAIDA-JUDICIAL-MANDADO (T35/EF-2, devlib2b) — a saída apura o que falta até a hora do REGISTRO: acumula as
// diárias vencidas antes de ler o estado (idempotente, fail-closed). Sem tarifa/serviço de diária, `errors>0` e a
// saída recusa (409 charges_missing); a dívida existente continua registrada.
export type JudicialExitAccruePort = (tenantId: string, processId: string, now: Date, actorId?: string) => Promise<AccrueProcessResult>;
// G3 P-JUDICIAL-PAGO-NO-ANTIGO — read-only: quem pagou TUDO no sistema antigo (conferido + billedThrough + sem
// outras cobranças + sem diária esperada) sai por ordem judicial SEM cobrar de novo (0.00), como a liberação já faz.
export type JudicialExitLegacyPaidInFullPort = (tenantId: string, processId: string, expectedDailyCount: number) => Promise<boolean>;

const EXIT_FORWARD_SKEW_MS = 5 * 60_000;

export class ImpoundExitService {
  constructor(
    private readonly repository: Pick<ImpoundRepository, "performJudicialExit">,
    private readonly chargeState: JudicialExitChargeStatePort,
    private readonly openDebt: JudicialExitOpenDebtPort,
    private readonly accrue: JudicialExitAccruePort,
    private readonly legacyPaidInFull: JudicialExitLegacyPaidInFullPort = () => Promise.resolve(false),
  ) {}

  // O processo já veio resolvido sob o escopo do ator (getWithScope no ImpoundService: 404 cross-tenant/fora do
  // recorte). Aqui: parse da ordem, origem, datas, apuração do débito, guardas e snapshot; o repo grava a tx.
  async exitByCourtOrder(actor: ImpoundActorContext, process: ImpoundProcess, body: Record<string, unknown>): Promise<ImpoundProcessExitResult> {
    const draft = parseJudicialExitBody(body);
    assertJudicialExitOrigin(process.status);
    const now = new Date();
    if (draft.exitAt.getTime() > now.getTime() + EXIT_FORWARD_SKEW_MS) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "exit_at_in_future", "exit_at nao pode estar no futuro alem da tolerancia.");
    }
    if (process.enteredAt && draft.exitAt.getTime() < process.enteredAt.getTime()) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "exit_at_before_entry", "exit_at nao pode anteceder a entrada.");
    }

    // asOf = a hora do REGISTRO, não a data digitada (T35/EF-2): a data retroativa fica como informação no ato e
    // não apaga diária. A saída apura o que falta até a hora do registro (como a liberação comum): acumula as
    // diárias vencidas ANTES de ler o estado. Sem tarifa/serviço de diária a apuração falha → 409 sem mutação.
    const accrued = await this.accrue(actor.tenantId, process.id, now, actor.userId);
    if (accrued.errors > 0) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "charges_missing", "Diárias não calculadas: apure o débito antes da saída judicial.");
    }
    // Sem cálculo do ledger → 409 sem mutação (charges_missing).
    const state = await this.chargeState(actor.tenantId, process.id, now);
    if (!state) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "charges_missing", "Débito não apurado: as diárias precisam estar calculadas antes da saída judicial.");
    }
    const { totalDueCents } = await this.openDebt(actor.tenantId, process.id);
    // G3 — pago no antigo: o estado apurado tem zero cobrança (exigibleCount 0) e débito 0 porque o sistema antigo
    // já recebeu tudo. É o ÚNICO caso que sai por ordem judicial sem cobrança lançada e sem débito maior que zero
    // (espelha a liberação: isLegacyPaidInFull migra o no_charges_posted e o debt_not_calculated).
    const legacyPaidInFull = await this.legacyPaidInFull(actor.tenantId, process.id, state.nAccrueAtFreeze);
    const debtCalculated = totalDueCents > 0 || legacyPaidInFull;

    // EM-3b — das 7 guardas da liberação padrão sobrevivem chargesMissing/noChargesPosted; authorityMissing/
    // recipientMissing são o parse da ordem/oficial (400). debtsUnsettled é COMPUTADO mas NÃO imposto (a dispensa
    // é da quitação, nunca da apuração); reconciliationPending/requirementUnmet não se aplicam ao judicial.
    const gate = {
      reconciliationPending: !state.reconciliationConsistent,
      chargesMissing: state.dailyShortfall > 0,
      noChargesPosted: state.exigibleCount === 0 && !legacyPaidInFull,
      debtsUnsettled: !state.debtsSettled,
      requirementUnmet: false,
    };
    if (gate.chargesMissing) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "charges_missing", "Diárias não calculadas: apure o débito antes da saída judicial.");
    }
    if (gate.noChargesPosted) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "no_charges_posted", "Sem linha de cobrança: o snapshot não tem o que fotografar.");
    }
    if (!debtCalculated) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "debt_not_calculated", "Débito apurado igual a zero: a saída judicial exige débito calculado e não zero.");
    }

    // A apuração acima só recusa cedo. O valor e o retrato que ficam no ato são relidos pelo repositório, depois da
    // trava do processo e na mesma transação (um lançamento confirmado no meio do caminho entra na conta).
    const input: JudicialExitInput = {
      tenantId: actor.tenantId,
      processId: process.id,
      courtCaseNumber: draft.courtCaseNumber,
      courtName: draft.courtName,
      officerName: draft.officerName,
      officerFunctionalId: draft.officerFunctionalId,
      orderReference: draft.orderReference,
      orderDocumentId: draft.documentId,
      exitAt: draft.exitAt,
      debtOpenAmount: centsToMoney(totalDueCents),
      debtSnapshot: judicialDebtSnapshot(state),
      confirmedDebtAmount: draft.confirmedDebtAmount,
      actorId: actor.userId,
      recordedAt: now,
    };
    return this.repository.performJudicialExit(input);
  }
}

// Runtime env-gate (memory×prisma), espelha os demais módulos. Os ports vêm do ChargeService MESMO singleton
// (memória) / promise cacheada (prisma) — read-only, sem alterar o consume padrão de release nem o charging.
export async function createDefaultImpoundExitService(repository: Pick<ImpoundRepository, "performJudicialExit">): Promise<ImpoundExitService> {
  const { createDefaultChargeService } = await import("../charging/charge.service.js");
  const { env } = await import("../../config/env.js");
  const chargeService = await createDefaultChargeService();
  const legacyPaidInFull: JudicialExitLegacyPaidInFullPort = async (tenantId, processId, expectedDailyCount) => {
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") return false; // memória não tem processo do antigo
    const { createPrismaLegacyBilledPeriodReader } = await import("../release/release-legacy-billed-period.js");
    const { prisma } = await import("../../database/prisma.js");
    const result = await createPrismaLegacyBilledPeriodReader(prisma)(tenantId, processId);
    return isLegacyPaidInFull(result, expectedDailyCount);
  };
  return new ImpoundExitService(
    repository,
    (tenantId, processId, now) => chargeService.getReleaseChargeState(tenantId, processId, now),
    (tenantId, processId) => chargeService.getPublicSummary(tenantId, processId),
    (tenantId, processId, now, actorId) => chargeService.accrueProcess(tenantId, processId, now, actorId),
    legacyPaidInFull,
  );
}
