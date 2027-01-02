import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { FinancialUowContext } from "../financial-uow/index.js";
import type { DailyCap, DailyModel, ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import type { AccrualSuspension } from "./charge.accrual.js";
import type { RemovalCatalogResolver } from "../authority/authority-removal.repository.js";
import type { TariffRepository } from "../tariffs/tariff.repository.js";
import type { ScopedPublishedResolver, TariffResolver } from "../tariffs/tariff-resolution.js";
import type { RemovalTariffTieBreakRecorder } from "./charge-removal-tariff.js";
import type { LegacyRemovalState } from "../release/release-legacy-billed-period.js";
import type { YardRepository } from "../yard/yard.repository.js";

export type ChargeActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω5P PR-07 — enums em INGLÊS validados na APP (SEM CHECK de enum no banco). Labels PT-BR ficam no DTO.
// REMOVAL   = encargo-base de remoção (art. 21 §2 / CTB 271 §1º) — 1 por processo (partial-unique).
// DAILY     = diária de estada (I4, motor); period_seq = ordinal DST-imune (chave de idempotência).
// ADDITIONAL= encargo avulso (guincho especial, içamento, etc.) registrado manualmente.
// ADJUSTMENT= correção retroativa append-only (RN-DIA-05 / I2): delta COM SINAL; NUNCA UPDATE/DELETE de valor.
export const CHARGE_KINDS = ["REMOVAL", "DAILY", "ADDITIONAL", "ADJUSTMENT"] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];

export const ACCRUAL_RUN_STATUSES = ["running", "partial", "completed", "failed"] as const;
export type AccrualRunStatus = (typeof ACCRUAL_RUN_STATUSES)[number];

// Encargo do ledger. Money = string canônica "0.00" (Decimal(12,2)); refDate = "YYYY-MM-DD" (legenda local).
export type ProcessCharge = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: ChargeKind;
  readonly periodSeq?: number;
  readonly refDate?: string;
  readonly description?: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly totalAmount: string;
  readonly paidAmount?: string;
  readonly currency: string;
  readonly tariffId?: string;
  readonly serviceCatalogId?: string;
  readonly serviceCatalogName?: string | null;
  readonly billingMode?: string;
  readonly informedQuantity?: string;
  readonly franchiseApplied?: string;
  readonly capApplied?: string;
  readonly capBaseQuantity?: string;
  readonly clientActionId?: string;
  readonly adjustmentOfChargeId?: string;
  readonly settledAt?: Date;
  readonly settlementNote?: string;
  readonly capReached?: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type DailyAccrualRun = {
  readonly id: string;
  readonly tenantId: string;
  readonly runDate: string; // "YYYY-MM-DD"
  readonly status: AccrualRunStatus;
  readonly processedCount: number;
  readonly accruedCount: number;
  readonly errorCount: number;
  // B-GRV-VARREDURA-DIARIA-500 — quantos processos faltavam quando a volta parou e em quantas fatias ela foi feita.
  readonly remainingCount?: number;
  readonly sliceCount: number;
  readonly startedAt: Date;
  readonly finishedAt?: Date;
  readonly createdAt: Date;
};

export type ListChargesInput = {
  readonly tenantId: string;
  readonly processId: string;
};

// Manual (charging:create) — REMOVAL/ADDITIONAL/ADJUSTMENT. DAILY NUNCA é criada por esta via (só pelo motor).
export type CreateManualChargeInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: Exclude<ChargeKind, "DAILY">;
  readonly description?: string;
  readonly quantity: string; // canonical "0.00"
  readonly unitAmount: string; // canonical "0.00"
  readonly totalAmount: string; // = quantity × unitAmount (assinado só p/ ADJUSTMENT)
  readonly currency: string;
  readonly refDate?: string; // "YYYY-MM-DD" — ADJUSTMENT: data corrigida
  readonly adjustmentOfChargeId?: string;
  // B-LEG-M03-03b: proveniência do item do catálogo (opcional — manual sem item segue como hoje)
  readonly serviceCatalogId?: string;
  readonly billingMode?: string;
  readonly informedQuantity?: string;
  readonly franchiseApplied?: string;
  readonly capApplied?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
  // B-LEG-M03-03r — o ator autenticado da rota: com ele, o repositório decide o recorte de pátio SOB a trava do
  // processo (guarda na transação). Ausente só nos ramos de SISTEMA (motor, jobs), que seguem a via de hoje.
  readonly scopeActor?: ChargeActorContext;
  // B-GRV-COBRANCA-MANUAL-REENVIO — chave do envio e impressão digital do pedido (só no lançamento à mão com chave).
  readonly manualActionId?: string;
  readonly manualRequestHash?: string;
};

export type CreateRemovalChargeInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly clientActionId: string;
  readonly serviceCatalogId: string;
  readonly tariffId: string;
  readonly unitAmount: string;
  readonly currency: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export interface RemovalChargePort {
  loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined>;
  findRemovalByClientAction(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined>;
  createRemovalCharge(input: CreateRemovalChargeInput): Promise<ProcessCharge>;
}

export type RemovalUnitContext = {
  readonly charges: RemovalChargePort;
  readonly resolveCatalog: RemovalCatalogResolver;
  readonly tariffRepo: Pick<TariffRepository, "findApplicable" | "list">;
  readonly scopedResolver: ScopedPublishedResolver;
  readonly recordTieBreak: RemovalTariffTieBreakRecorder;
  /**
   * B-LEG-M03-03r — trava o processo (FOR UPDATE) e decide o recorte de pátio do ator NA transação da unidade,
   * antes do replay e de qualquer escrita; as travas ficam até o fim da unidade. Os runners do produto (Prisma e
   * memória) fornecem; opcional só para dublês de teste antigos que montam o contexto à mão.
   */
  readonly lockProcessAndAssertScope?: (actor: ChargeActorContext, processId: string) => Promise<void>;
  /** Guarda de remoção sob a mesma trava, fornecida pelo runner Prisma que lê a conferência. */
  readonly assertLegacyRemovalAllowed?: (tenantId: string, processId: string) => Promise<void>;
};

export interface RemovalUnitRunner {
  run<T>(tenantId: string, work: (context: RemovalUnitContext) => Promise<T>): Promise<T>;
  peekRemoval(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined>;
}

export class RemovalDuplicateActionError extends Error {
  constructor() {
    super("Removal client action already exists.");
    this.name = "RemovalDuplicateActionError";
  }
}

type AccrueDailyChargeBase = {
  readonly excludedDailyIds?: ReadonlySet<string>; // linhas que a venda estorna na mesma transação
  readonly tenantId: string;
  readonly processId: string;
  readonly refDate: string; // "YYYY-MM-DD"
  readonly unitAmount: string; // canonical "0.00"
  readonly tariffId?: string;
  readonly serviceCatalogId?: string;
  readonly currency: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Acumulação de UMA diária faltante (motor → repo). A-01: o ordinal LÓGICO do período devido (duePeriodSeq +
// ocorrência daquela refDate no horizonte) é SEPARADO do ordinal FÍSICO do ledger (period_seq), que o repo aloca
// sob o lock do processo (max+1). A cobertura é o líquido positivo por refDate — DAILY zerada por estorno não
// cobre período. O ramo periodSeq é a via histórica de chamada DIRETA ao repo (ordinal físico = chave de
// idempotência); o motor só usa o ramo duePeriodSeq.
export type AccrueDailyChargeInput =
  | (AccrueDailyChargeBase & {
      readonly duePeriodSeq: number;
      readonly refDateOccurrence: number;
      readonly periodSeq?: undefined;
    })
  | (AccrueDailyChargeBase & {
      readonly periodSeq: number;
      readonly duePeriodSeq?: undefined;
      readonly refDateOccurrence?: undefined;
    });

export type AccrueDailyChargeResult = {
  readonly created: boolean;
  readonly charge?: ProcessCharge;
};

export type DueDailyChargeInput = Extract<AccrueDailyChargeInput, { readonly duePeriodSeq: number }>;


// B-LEG-M03-03b — resolvedor de metadados do catálogo (free_allowance, quantity_cap) para R-1 e R-2.
// Injetado no ChargeService; o repositório memory provê stub, o Prisma lê de service_catalog.
export type ServiceCatalogMetaResolver = (input: {
  readonly tenantId: string;
  readonly serviceCatalogId: string;
}) => Promise<{ readonly freeAllowance: number | null; readonly quantityCap: number | null } | undefined>;

// B-LEG-M03-03b (R-9) — diária SIMULADA até a data pedida: ainda não lançada, sem id, unitário = tarifa da entrada.
export type ProjectedDailyLine = {
  readonly kind: "DAILY";
  readonly periodSeq: number;
  readonly refDate: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly totalAmount: string;
  readonly currency: string;
  readonly projected: true;
};

export type ChargeStatementAsOfSource = "now" | "frozen" | "requested";

// Contexto de acumulação de um processo (juntando impound_processes + jurisdiction_profiles + yards.timezone).
// enteredAt undefined ⇒ processo ainda não entrou (t0 ausente) → nada acumula. frozenAt ⇒ T_stop.
export const NO_CURRENT_TARIFF_WARNING = {
  code: "NO_CURRENT_TARIFF",
  message: "Não há tarifa vigente para a filial e a categoria do veículo.",
} as const;

export const NO_DAILY_SERVICE_WARNING = {
  code: "NO_DAILY_SERVICE",
  message: "O perfil deste convênio não tem serviço de diária. As diárias não estão sendo lançadas e o carro não sai até o cadastro ser completado.",
} as const;

/** Diária devida e ainda não lançada, com o motivo em uma frase para a tela. */
export type DailyPendingWarning = { readonly code: string; readonly message: string };

/** B-69 — sem tarifa a conta fica em R$ 0,00; a frase diz quantas diárias ela deixa de fora. */
export function dailyPendingWarning(warning: EntryTariffWarning, missingDailies: number): DailyPendingWarning {
  if (warning.code !== NO_CURRENT_TARIFF_WARNING.code) return warning;
  return { code: warning.code, message: `Falta tarifa para ${missingDailies} ${missingDailies === 1 ? "diária" : "diárias"}.` };
}

export type EntryTariffWarning = typeof NO_CURRENT_TARIFF_WARNING | typeof NO_DAILY_SERVICE_WARNING;

export type AccrualContext = {
  readonly tenantId: string;
  readonly processId: string;
  // Situação do processo, lida junto do resto. `frozenAt` NÃO diz que a liberação está aberta: quem já saiu também o guarda.
  readonly processStatus?: string;
  readonly enteredAt?: Date;
  readonly frozenAt?: Date;
  readonly timezone: string;
  readonly scope: ProfileScope;
  readonly model: DailyModel;
  readonly cap: DailyCap;
  readonly dailyServiceCatalogId?: string;
  readonly branchId?: string;
  readonly entryBranchId?: string | null;
  readonly vehicleCategory?: string;
  readonly suspensions: readonly AccrualSuspension[];
  // B-LEG-M03-03a (R-6) — as quatro colunas do retrato do processo (congeladas na abertura pelo gatilho;
  // processo anterior à migração ⇒ false/NULL, conta como hoje). F/C são a parte inteira lida pelo motor.
  readonly dailyDateMidnightRule?: boolean;
  readonly dailyDateOvernightRule?: boolean;
  readonly dailyFreeAllowance?: number | null; // F — regime_daily_free_allowance
  readonly dailyItemCap?: number | null; // C — regime_daily_quantity_cap
  // B-LEG-M03-CONFERENCIA-PERIODO — só em processo mapeado do sistema antigo (o só promovido do arquivo segue sem os
  // dois até a P2). legacyHold = a conferência não está "conferido" com resposta: nenhuma diária é lançada nem débito
  // quitado. legacyBilledThrough: undefined = não veio do antigo; null = o antigo não cobrou nada (ou ainda parado).
  readonly legacyHold?: boolean;
  readonly legacyBilledThrough?: string | null;
  // B-PAGOU-PARA-DIARIA — instante em que a quitação parou a diária; ausente = a conta corre.
  readonly dailyPaidStopAt?: Date;
  // F2 — pagou tudo no sistema antigo: fim do dia da parada, no fuso do pátio; `legacyBilledThrough` é esse mesmo dia.
  readonly legacyPaidStopAt?: Date;
};

export type AccrueProcessResult = {
  readonly examined: boolean; // false se o processo não tem t0 (nada a fazer)
  readonly accrued: number; // diárias criadas neste passe
  readonly errors: number; // periods bloqueados por fail-closed (sem tarifa)
};

// Memória de cálculo (RN-DIA-06) — a base fiel que a guia PDF client-side (PR-08) consome. Só READ.
export type ChargeStatementCap = {
  readonly model: DailyModel;
  readonly cap: DailyCap;
  readonly capCount: number | null; // teto em diárias (null = ilimitado)
  readonly nDue: number; // devidas pelo tempo decorrido
  readonly nCharged: number; // depois da franquia da diária (R-6): max(0, nDue − F)
  readonly nAccrue: number; // efetivamente devidas (min(nDue,cap))
  readonly capReached: boolean;
  // B-LEG-M03-03a (R-6) — termos congelados no retrato (parte inteira); null = sem termo.
  readonly dailyFreeAllowance: number | null;
  readonly dailyItemCap: number | null;
};

/** Isenção validada a partir do recibo imutável de entrada. */
export type RegisteredEntryExemption = {
  readonly reason: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly registeredAt: string;
};

export type EntryExemptionReference = Omit<RegisteredEntryExemption, "reason">;

export type ChargeStatement = {
  readonly exemption?: RegisteredEntryExemption;
  readonly legacyRemovalState: LegacyRemovalState | "already_charged";
  // B-LEG-M03-CONFERENCIA-PERIODO — veículo do sistema antigo em conferência: o livro aparece, mas o saldo não está fechado.
  readonly underReview?: true;
  readonly processId: string;
  readonly currency: string;
  readonly lines: readonly ProcessCharge[];
  // B-LEG-M03-03b (R-8): paid/balance por tipo, calculados no servidor (ADJUSTMENT dobra no líquido da linha que
  // aponta; a linha do tipo ADJUSTMENT traz paid/balance "0.00" para não contar o ajuste duas vezes).
  readonly subtotals: ReadonlyArray<{ readonly kind: ChargeKind; readonly total: string; readonly paid: string; readonly balance: string }>;
  readonly total: string;
  readonly paidTotal: string; // R-8: Σ líquido das exigíveis quitadas
  readonly balance: string; // R-8: = getPublicSummary().totalDueCents (um só valor de débito em todas as superfícies)
  readonly asOfSource: ChargeStatementAsOfSource; // R-9
  // R-9 (só com ?asOf): diárias simuladas até a data; nada é gravado.
  readonly projection?: {
    readonly lines: readonly ProjectedDailyLine[];
    readonly total: string;
    readonly balance: string;
    readonly blocked?: "no_current_tariff";
    // B-LEG-M03-CONFERENCIA-PERIODO — a causa, quando é a conferência do sistema antigo. Fica num campo próprio porque o
    // leilão só recusa o lote ao ler o valor conhecido de `blocked`: um valor novo ali passaria com saldo incompleto.
    readonly blockedBy?: "legacy_billed_period_unconfirmed" | "no_daily_service";
  };
  readonly cap?: ChargeStatementCap; // ausente se não há t0 (processo não entrou)
  readonly asOf: string; // ISO — instante da projeção (min(now, frozen_at))
  // C3 — sinaliza inconsistência OBSERVÁVEL: nº de DAILY persistidas > nAccrue projetado (congelamento retroativo /
  // queda de teto). O ledger é append-only (não estorna aqui); a reconciliação real (ADJUSTMENT de estorno ou
  // recusa de frozen_at retroativo) é REQUISITO de PR-10. Aqui apenas EXPOMOS a pendência com honestidade.
  readonly reconciliationPending: boolean;
  // B-69 — diárias devidas que não entraram na conta por falta de tarifa ou de serviço de diária. Ausente quando não há.
  readonly dailyPending?: DailyPendingWarning & { readonly count: number };
  readonly overAccruedDailies: number; // #DAILY persistidas − nAccrue (0 quando consistente)
};

// Ω5P PR-10a (D-Ω5P-07 / F1) — QUITAÇÃO manual (registro SEM PSP) + reconciliação por ESTORNO. O settle carimba
// settled_* nas linhas exigíveis (NUNCA amount — o ledger é amount-imutável) e, na MESMA operação, ESTORNA as
// DAILYs sobre-acumuladas (ADJUSTMENT negativo append-only) e emite 1 CustodyEvent SETTLEMENT (§2.8: sem PII).
export type EstornoInstruction = {
  readonly dailyChargeId: string; // a DAILY sobre-acumulada a reconciliar (o RESÍDUO p/ zerar o líquido é computado sob lock)
  readonly currency: string; // moeda do ADJUSTMENT de estorno a postar (= a da DAILY)
};

export type SettleProcessInput = {
  readonly tenantId: string;
  readonly origin?: "online" | "auctioneer";
  readonly paymentCredits?: readonly { readonly chargeId: string; readonly amountCents: number }[];
  readonly accountingReceiptId?: string;
  readonly processId: string;
  readonly estornos: readonly EstornoInstruction[]; // DAILYs a estornar (service-computed; idempotente no repo)
  readonly note?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
  // B-LEG-M03-04a — alocação parcial EXPLÍCITA: quando presente, a quitação carimba SOMENTE estas linhas
  // exigíveis (sempre validadas pelo serviço contra as linhas pendentes do servidor); undefined = total.
  readonly onlyChargeIds?: readonly string[];
};

export type ReverseDailyChargesInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly estornos: readonly EstornoInstruction[]; // DAILYs a estornar (service-computed; idempotente no repo)
  readonly description: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

/** B-LEG-M03-08a — reabertura das cobranças de UM ato estornado: só os ids do recibo, só com o carimbo daquele ato. */
export type ReopenSettledChargesInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly settlementId: string;
  readonly chargeIds: readonly string[];
  readonly settledAt: Date; // `paid_at` do ato: carimbo diferente = o ledger mudou, e nada é reaberto
  readonly actorId?: string;
  readonly occurredAt: Date;
};

/** B-PAGOU-PARA-DIARIA — a quitação de tudo para a diária em `stoppedAt`; `recordedAt` é a hora de gravação do ato. */
export type StopDailiesPaidInFullInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly stoppedAt: Date;
  readonly recordedAt: Date;
};

/** B-PAGOU-PARA-DIARIA — o estorno religa a diária só quando o ato desfeito sustentava a parada. */
export type ResumeDailiesAfterReversalInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly reversedActRecordedAt: Date; // `createdAt` do recibo estornado
};

export type SettleResult = {
  readonly settledTotal: string; // total do livro APÓS o estorno; excedente de desconto não abate outro encargo (canônico "0.00")
  readonly settledCount: number; // linhas exigíveis carimbadas settled_* neste passe
  readonly estornoCount: number; // ADJUSTMENTs de estorno criados neste passe (0 = já reconciliado)
  readonly chargeIds: readonly string[]; // ids exigíveis quitados (referências §2.8 no payload SETTLEMENT)
};

// Estado do ledger para o GATE DE LIBERAÇÃO (I5) — computado pelo charging (dono de process_charges) e consumido
// pelo release.service. debtsSettled/reconciliationConsistent alimentam as guardas I5; overAccruedDailyIds guia o
// estorno do settle; persistedDailyCount/nDueNow alimentam o freeze-retroactive do salto A.
export type ReleaseChargeState = {
  readonly exemption?: EntryExemptionReference;
  readonly debtsSettled: boolean; // nenhuma linha exigível (REMOVAL/DAILY/ADDITIONAL) com settled_at NULL
  readonly reconciliationConsistent: boolean; // toda DAILY sobre-acumulada tem estorno ADJUSTMENT
  readonly settledTotal: string; // total do livro, mesma regra (canônico "0.00")
  readonly overAccruedDailyIds: readonly string[]; // DAILYs além do teto (asOf=min(now,frozen_at)) que EXIGEM estorno
  readonly persistedDailyCount: number; // nº de DAILY no ledger
  readonly nDueNow: number; // nDue (uncapped, time-based) AT now — freeze-retroactive se < persistedDailyCount
  readonly nAccrueAtFreeze: number; // nAccrue (capado) em asOf=min(now,frozen_at)
  readonly dailyShortfall: number; // max(0, nAccrueAtFreeze - persistedDailyCount)
  readonly exigibleCount: number; // nº de linhas exigíveis (kind <> ADJUSTMENT)
  readonly enteredAt?: Date;
  readonly frozenAt?: Date;
};

export class ChargeError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ChargeError";
  }
}

export class SettlementBlockedByStuckNfseError extends ChargeError {
  constructor(readonly count: number) {
    super(422, "CHARGE_FISCAL_NFSE_STUCK", "fiscal_nfse_stuck",
      "Há NFS-e em processamento há pelo menos dois dias neste pátio.");
  }
}

// B-LEG-M03-03b — lançamento COM item do catálogo (POST …/charges com serviceCatalogId). O serviço resolve a
// tarifa, a modalidade e os termos do catálogo; o REPOSITÓRIO lê a base do teto SOB a trava do processo e aplica
// R-1 a R-3 por applyItemTerms (charge.item-terms.ts) na MESMA transação em que grava a linha.
export type CreateChargeWithItemInput = {
  /** Definido pelo serviço de lançamento avulso. A conferência lança o próprio reboque em aberto. */
  readonly checkLegacyRemoval?: true;
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly serviceCatalogId: string;
  readonly tariffId?: string;
  readonly billingMode: "DISTANCE" | "HOURLY" | "UNIT" | "AMOUNT";
  readonly informedQuantity: string; // "0.00" — a quantidade digitada (AMOUNT: "1.00")
  readonly franchise: string | number | null; // service_catalog.free_allowance (NULL = não configurado)
  readonly itemCap: string | number | null; // service_catalog.quantity_cap (NULL = não configurado)
  readonly unitAmount: string; // "0.00" — tarifa vigente na entrada (AMOUNT: o valor digitado)
  readonly currency: string;
  readonly description?: string;
  readonly refDate?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
  // B-LEG-M03-03r — o ator autenticado da rota (guarda de pátio na transação); ausente nos ramos de SISTEMA.
  readonly scopeActor?: ChargeActorContext;
  // B-GRV-COBRANCA-MANUAL-REENVIO — chave do envio e impressão digital do pedido (só no lançamento à mão com chave).
  readonly manualActionId?: string;
  readonly manualRequestHash?: string;
};

// B-GRV-COBRANCA-MANUAL-REENVIO — identidade do envio de um lançamento à mão. Não entra em DTO, evento nem auditoria.
export type ManualChargeKey = {
  readonly manualActionId: string;
  readonly manualRequestHash: string;
};

/** A cobrança já gravada com a chave, com o que decide se o envio é o mesmo. */
export type StoredManualCharge = {
  readonly charge: ProcessCharge;
  readonly createdBy?: string;
  readonly manualRequestHash: string;
};

export type SubmitManualChargeResult = { readonly charge: ProcessCharge; readonly replayed: boolean };

export type EntryCompositionReceipt = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly processId: string;
  readonly requestHash: string;
  readonly exempt: boolean;
  readonly exemptionReason?: string;
  readonly chargeIds: readonly string[];
  readonly createdAt: Date;
};

export type RegisterEntryCompositionInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly processId: string;
  readonly requestHash: string;
  readonly exemptionReason?: string;
  readonly charges: readonly CreateChargeWithItemInput[];
  // B-LEG-M03-03r — o ator autenticado da rota (guarda de pátio na transação, antes do replay).
  readonly scopeActor?: ChargeActorContext;
};

export type RegisterEntryCompositionResult = {
  readonly receipt: EntryCompositionReceipt;
  readonly charges: readonly ProcessCharge[];
  readonly idempotentReplay: boolean;
};

// ── B-LEG-M03-04a — ATO de quitação manual no balcão (fluxo 015; plano B-LEG-M03-04 §3) ─────────────────
// UMA transação RLS por ato: período (advisory SHARED) → FOR UPDATE do processo → recálculo/congelamento do
// M03-03 → UM título/UM recebimento pela unidade financeira → carimbo só nas linhas realmente pagas →
// ato append-only com snapshot IMUTÁVEL do recibo. Falhou qualquer passo ⇒ NADA fica gravado.

/** Porta mínima do ledger que o ato usa DENTRO da unidade (repo ligado ao tx no Prisma; singleton em memória). */
export interface SettlementChargePort {
  loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined>;
  listCharges(input: ListChargesInput): Promise<readonly ProcessCharge[]>;
  settleProcess(input: SettleProcessInput): Promise<SettleResult>;
  /**
   * B-LEG-M03-08a — tira o carimbo `settled_*` das cobranças do ato (nunca `amount`) e encadeia 1 evento
   * SETTLEMENT_REVERSAL, sob a trava do processo. A contagem tem de bater com a do recibo; senão 409 e nada muda.
   */
  reopenSettledCharges(input: ReopenSettledChargesInput): Promise<number>;
  /** B-PAGOU-PARA-DIARIA — grava a parada, se ainda não há uma. Só dentro da unidade do ato, com o processo travado. */
  stopDailiesPaidInFull(input: StopDailiesPaidInFullInput): Promise<void>;
  /** B-PAGOU-PARA-DIARIA — tira a parada que o ato estornado sustentava; a gravada antes dele fica. */
  resumeDailiesAfterReversal(input: ResumeDailiesAfterReversalInput): Promise<void>;
}

/** Recorte do processo travado (FOR UPDATE) que o ato precisa: status do corte de leilão + identificação do pagador. */
export type SettlementProcessRef = {
  readonly status: string;
  readonly ownerName?: string;
  readonly driverName?: string;
  readonly vehiclePlate?: string;
  // B-LEG-M03-03r — o pátio e a autoridade lidos SOB a trava (o recorte decide sobre eles, nunca sobre o portão).
  readonly yardId?: string | null;
  readonly profileId?: string;
};

/**
 * B-GRV-PATIO-INTEGRACOES — o que a guarda na transação devolve: a conta cadastrada do pátio do processo, lida da
 * MESMA linha de `yards` que ela trava `FOR SHARE` até o fim da transação. `null` = processo sem pátio ou pátio sem
 * conta: a baixa de dinheiro recusa (sem fallback para outra conta da organização).
 */
export type ChargeLockedYardScope = {
  readonly yardFinancialAccountId: string | null;
};

/** Linha do recibo: o que foi pago por linha do ledger neste ato (allowlist — sem PII além do que o impresso exige). */
export type ManualSettlementReceiptLine = {
  readonly chargeId: string;
  readonly kind: ChargeKind;
  readonly refDate?: string;
  readonly description?: string;
  readonly amount: string; // decimal canônico; negativo na linha de crédito do retrato
};

/**
 * Recibo ESTRUTURADO e VERSIONADO (receipt_snapshot). Reimpressão lê o snapshot e NUNCA recalcula (A-07).
 * §allowlist: sem tenant_id, token, bucket, path, base64 ou segredo. settledTotal/settledCount/estornoCount/
 * chargeIds espelham a resposta legada do settle para o replay devolver o MESMO corpo.
 */
export type ManualSettlementReceiptV1 = {
  readonly version: 1;
  readonly settlementId: string;
  readonly processId: string;
  readonly titleId: string;
  readonly entryId: string;
  readonly accountId: string;
  readonly paymentMethod: string;
  readonly amount: string; // valor REALMENTE recebido (canônico "0.00")
  readonly currency: string;
  readonly partyName: string; // pagador: proprietário ?? condutor ?? placa ?? "Responsável não identificado"
  readonly paidAt: string; // ISO
  readonly lines: readonly ManualSettlementReceiptLine[];
  readonly settledTotal: string; // total do livro APÓS o ato, mesma regra (campo legado)
  readonly settledCount: number;
  readonly estornoCount: number;
  readonly chargeIds: readonly string[]; // ids carimbados neste ato (campo legado)
  readonly note?: string;
};

// ── B-LEG-M03-04b (F2b) — recibo v2: a fotografia dos dados que o sistema JÁ tem, congelada no ato ───────────
// Timbre = processo → pátio → filial (Branch), uma resolução só. Sem pátio ou sem filial a quitação SEGUE e o
// timbre sai todo nulo (EM-F2B-SEM-FILIAL, D-DONO-1812-QUITACAO-SEM-FILIAL-SEGUE). `branchId` e
// `logoAttachmentId` são referências INTERNAS do JSON (para a rota binária do logo congelado) e nunca entram no
// DTO, no log nem na auditoria.
export type ManualSettlementReceiptLetterhead = {
  readonly branchId: string | null;
  readonly logoAttachmentId: string | null;
  readonly legalName: string | null; // Branch.name (campos 2 e 32)
  readonly street: string | null;
  readonly number: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly phone: string | null;
  readonly email: string | null; // Branch.company_email
  readonly cnpj: string | null; // Branch.cnpj (campo adicional aprovado)
};

export type ManualSettlementReceiptPayer = {
  readonly role: "PAYER" | "OWNER" | null; // null = nome congelado no processo, sem documento
  readonly name: string;
  readonly documentType: string | null;
  readonly document: string | null;
};

export type ManualSettlementReceiptLineV2 = ManualSettlementReceiptLine & {
  readonly quantity: string | null;
  readonly quantityCap: string | null;
  readonly unitAmount: string | null;
  readonly billingMode: string | null;
  readonly periodSeq: number | null;
};

export type SettlementOnlineAllocation = Readonly<{
  moneyEventId: string;
  entryId: string;
  serviceCents: number;
  occurredAt: string;
  postingDate: string;
}>;

export type ManualSettlementReceiptV2 = Omit<ManualSettlementReceiptV1, "version" | "lines"> & {
  readonly version: 2;
  readonly issuedAt: string; // = impound_manual_settlements.created_at
  /** Agrupamento apenas para fotografias emitidas após esta alteração. */
  readonly dailyGroupingVersion?: 1;
  readonly origin?: "online";
  readonly postingDate?: string;
  readonly allocations?: readonly SettlementOnlineAllocation[];
  readonly lines: readonly ManualSettlementReceiptLineV2[];
  readonly letterhead: ManualSettlementReceiptLetterhead;
  readonly payer: ManualSettlementReceiptPayer;
  readonly ownerName?: string;
  readonly entry: { readonly date: string | null; readonly time: string | null; readonly timezone: string };
  /** Só quando a entrada foi corrigida depois da saída: o recibo mostra a data nova com as diárias da antiga. */
  readonly entryNotice?: string;
  readonly call: { readonly origin: string; readonly removalDocumentNumber: string | null };
  readonly vehicle: {
    readonly type: string | null;
    readonly plate: string | null;
    readonly brand: string | null;
    readonly model: string | null;
    readonly color: string | null;
    readonly chassis: string | null;
    readonly renavam: string | null;
  };
  readonly billingPeriod: { readonly start: string | null; readonly end: string | null };
};

/** União versionada: v1 (anterior à F2b) continua legível sem backfill; todo recibo novo nasce v2. */
export type ManualSettlementReceipt = ManualSettlementReceiptV1 | ManualSettlementReceiptV2;

/** Fontes vivas lidas DENTRO da unidade do ato (mesma transação, depois da trava do processo). */
export type SettlementReceiptSources = {
  readonly process: {
    readonly enteredAt: Date | null;
    readonly entryNotice?: string;
    readonly originAuthority: string;
    readonly removalDocumentNumber: string | null;
    readonly vehicleTypeName: string | null;
    readonly vehicleCategory: string | null;
    readonly vehiclePlate: string | null;
    readonly vehicleBrand: string | null;
    readonly vehicleModel: string | null;
    readonly vehicleColor: string | null;
    readonly vehicleChassis: string | null;
    readonly vehicleRenavam: string | null;
  };
  readonly yardTimezone: string | null;
  /** Filial do pátio do processo; null = sem pátio ou pátio sem filial. */
  readonly branch: ManualSettlementReceiptLetterhead | null;
  readonly ownerName?: string;
  readonly payer: { readonly role: "PAYER" | "OWNER"; readonly snapshot: { readonly displayName: string; readonly documentType: string; readonly documentKey?: string } } | null;
  /** Limite de quantidade do catálogo por service_catalog_id (null = sem limite configurado). */
  readonly catalogQuantityCaps: Readonly<Record<string, string | null>>;
};

/** Resultado do ato: recibo + se ele é REPLAY (mesmo tenant/ator/client_action_id + mesmo fingerprint). */
export type ManualSettlementActResult = {
  readonly kind: "settlement";
  readonly replayed: boolean;
  readonly receipt: ManualSettlementReceipt;
};

/**
 * Ato de RECONCILIAÇÃO (devido ZERO) — B-LEG-M03-04a. Não resta linha pagável, mas há exigível NÃO quitada
 * (DAILY sobre-acumulada com líquido ≠ 0, ou linha zerada por ADJUSTMENT). Nenhum dinheiro muda de mão:
 * sem título, sem recebimento, sem conta e sem recibo gravado (`impound_manual_settlements` exige
 * title_id/entry_id NOT NULL e CHECK amount > 0). O ato faz só o que o legado fazia — estorno residual
 * (ADJUSTMENT append-only), carimbo settled_* e 1 evento SETTLEMENT na cadeia — e é a ÚNICA rota que
 * alcança o gate de liberação nesse estado (reconciliationConsistent + debtsSettled): sem ela o processo
 * cuja única pendência é sobre-acumulada nunca sairia do pátio (impound-payments L16: "a baixa manual
 * reconcilia como hoje").
 */
export type ManualSettlementReconciliationResult = {
  readonly kind: "reconciliation";
  readonly processId: string;
  readonly settledTotal: string;
  readonly settledCount: number;
  readonly estornoCount: number;
  readonly chargeIds: readonly string[];
  readonly note?: string;
};

export type ManualSettlementResult = ManualSettlementActResult | ManualSettlementReconciliationResult;

export type StoredManualSettlementLine = {
  readonly chargeId: string;
  readonly amount: string;
};

export type OnlineSettlementUnlink = {
  readonly tenantId: string;
  readonly receiptId: string;
  readonly settlementId: string;
  readonly occurredAt: Date;
  readonly postingDate: string;
} & ({ reason: "refund"; triggerMoneyEventId: string } | { reason: "dispute"; disputeId: string });

/** O ato como está gravado (impound_manual_settlements + lines). */
export type StoredManualSettlement = {
  readonly id: string;
  readonly origin: "counter" | "online";
  readonly paymentIntentId: string | null;
  readonly receiptId: string | null;
  readonly actNumber: number | null;
  readonly onlineUnlinked?: boolean;
  readonly onlineUnlink?: OnlineSettlementUnlink;
  readonly postingDate: string | null;
  readonly allocations?: readonly SettlementOnlineAllocation[];
  readonly tenantId: string;
  readonly processId: string;
  readonly actorUserId?: string;
  readonly publicPrincipalId?: string;
  readonly clientActionId: string;
  readonly requestFingerprint: string;
  readonly titleId: string;
  readonly entryId: string;
  readonly accountId: string;
  readonly paymentMethod: string;
  readonly amount: string;
  readonly paidAt: Date;
  readonly receipt: ManualSettlementReceipt;
  readonly lines: readonly StoredManualSettlementLine[];
  readonly createdAt: Date;
};

export type PeekedManualSettlement = StoredManualSettlement & { readonly reversed: boolean };

export type OnlineSettlementOrigin = {
  readonly origin: "online";
  readonly paymentIntentId: string;
  readonly receiptId: string;
  readonly actNumber: number;
  readonly postingDate: string;
};

export type InsertManualSettlementInput = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly clientActionId: string;
  readonly requestFingerprint: string;
  readonly titleId: string;
  readonly entryId: string;
  readonly accountId: string;
  readonly paymentMethod: string;
  readonly amount: string;
  readonly paidAt: Date;
  readonly receipt: ManualSettlementReceipt;
  readonly lines: readonly StoredManualSettlementLine[];
  /** F2b — instante do ato, o MESMO copiado para `issuedAt` do recibo v2 (default: agora). */
  readonly createdAt?: Date;
} & (
  | ({ readonly actorUserId: string; readonly createdBy: string; readonly publicPrincipalId?: never }
    & ({ readonly origin?: "counter" } | (OnlineSettlementOrigin & { readonly allocations?: readonly SettlementOnlineAllocation[] })))
  | (OnlineSettlementOrigin & {
      readonly publicPrincipalId: string;
      readonly actorUserId?: never;
      readonly createdBy?: never;
      readonly allocations?: readonly SettlementOnlineAllocation[];
    })
);

/**
 * Marcador de violação de unicidade do ato (ação/entrada/linha). Lançado DENTRO da tx — no Prisma o P2002
 * aborta a transação inteira; o serviço relê o vencedor FORA da tx e decide replay (fingerprint igual) ou 409.
 */
export class ManualSettlementDuplicateActionError extends Error {
  constructor(readonly constraint: string) {
    super(`Manual settlement unique violation: ${constraint}`);
    this.name = "ManualSettlementDuplicateActionError";
  }
}

/** Depósito do ato, ligado à transação corrente (nunca abre tx própria). */
export interface ManualSettlementStore {
  insert(input: InsertManualSettlementInput): Promise<StoredManualSettlement>;
  findByAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredManualSettlement | undefined>;
  findById(tenantId: string, settlementId: string): Promise<StoredManualSettlement | undefined>;
  /** B-LEG-M03-04d — atos do processo, do mais novo para o mais antigo (`paid_at` desc, `id` desc). */
  listByProcess(tenantId: string, processId: string): Promise<readonly SettlementReceiptListItem[]>;
}

/** B-LEG-M03-08a — o estorno de um ato, como está gravado (impound_settlement_reversals, só-inserção). */
export type StoredSettlementReversal = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly settlementId: string;
  readonly titleId: string;
  readonly originalEntryId: string;
  readonly counterEntryId: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly requestFingerprint: string;
  readonly reason: string;
  readonly reopenedChargeCount: number;
  readonly occurredAt: Date;
};

/** Violação de unicidade do estorno (recibo ou chave de ação): a transação caiu; o serviço relê fora dela. */
export class SettlementReversalDuplicateError extends Error {
  constructor(readonly constraint: string) {
    super(`Settlement reversal unique violation: ${constraint}`);
    this.name = "SettlementReversalDuplicateError";
  }
}

/** Depósito do estorno, ligado à transação corrente (nunca abre tx própria). */
export interface SettlementReversalStore {
  insert(record: StoredSettlementReversal): Promise<StoredSettlementReversal>;
  findBySettlement(tenantId: string, settlementId: string): Promise<StoredSettlementReversal | undefined>;
  findByAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredSettlementReversal | undefined>;
}

export type SettlementReversalResult = {
  readonly reversal: StoredSettlementReversal;
  readonly amount: string;
  readonly currency: string;
  readonly replayed: boolean;
};

/** Recibo original (imutável) mais o estorno, quando houver. */
export type ManualSettlementReceiptDetail = {
  readonly receipt: ManualSettlementReceipt;
  readonly reversal: StoredSettlementReversal | null;
};

/** B-LEG-M03-04d — item da lista de recibos: só o que a tela mostra na linha (sem organização, ator ou snapshot). */
export type SettlementReceiptListItem = {
  readonly id: string;
  readonly paidAt: Date;
  readonly amount: string;
  readonly currency: string;
  readonly paymentMethod: string;
  readonly reversedAt: Date | null; // B-LEG-M03-08a — quando o ato foi estornado; nulo enquanto vale
};

/**
 * Contexto da unidade do ato: as peças financeiras compartilhadas (títulos/lançamentos/cheques + guard de
 * período in-tx), o ledger ligado ao MESMO tx e o depósito do ato. `findProcessForUpdate` trava o processo
 * ANTES de qualquer row lock financeiro (ordem global: advisory → processo → título).
 */
export type SettlementUnitContext = {
  assertAuctionAccountingScope?(actor: ChargeActorContext, process: SettlementProcessRef): Promise<ChargeLockedYardScope>;
  readonly auctionAccounting?: import("../auction/auction-accounting.types.js").AuctionAccountingStore;
  observeManualCutover(): Promise<boolean>;
  readonly fin: FinancialUowContext;
  readonly onlinePayments: import("../impound-payments/impound-payment.online-apply.js").OnlinePaymentUnitStore;
  lockProcessYard(process: SettlementProcessRef): Promise<ChargeLockedYardScope>;
  readonly onlineMoney: import("../impound-payments/impound-payment.online-money.js").OnlineIngressStore;
  captureOnlineSettlement(tenantId: string, processId: string): void;
  unlinkOnlineSettlement(unlink: OnlineSettlementUnlink): Promise<void>;
  onlineSavepoint(): Promise<() => Promise<void>>;
  readonly charges: SettlementChargePort;
  readonly settlements: ManualSettlementStore;
  readonly reversals: SettlementReversalStore; // B-LEG-M03-08a
  lockReturnSpot(tenantId: string, spotId: string): Promise<void>;
  undoReleasedInYard(input: { tenantId: string; processId: string; spotId: string; yardId: string | null; actorId: string; occurredAt: Date }): Promise<void>;
  findProcessForUpdate(tenantId: string, processId: string): Promise<SettlementProcessRef | undefined>;
  /** B-LEG-M03-03r — recorte de pátio do ator decidido NA transação, depois da trava do processo e antes do replay. */
  // B-GRV-PATIO-INTEGRACOES — devolve a conta cadastrada do pátio, lida sob a mesma trava (a baixa só usa essa conta).
  assertActorScopeAfterProcessLock(actor: ChargeActorContext, process: SettlementProcessRef): Promise<ChargeLockedYardScope>;
  countStuckNfse(tenantId: string, yardId: string, now: Date): Promise<number>;
  /** D7 — rito fiscal obrigatório antes de estornar COM nota fiscal viva (fail-closed 422). */
  assertFiscalRitoBeforeReversal(tenantId: string, processId: string): Promise<void>;
  /** F2b — fotografia do recibo v2: processo, pátio/fuso, filial/timbre, pagador e limites, lidos NESTA transação. */
  loadReceiptSources(tenantId: string, processId: string, catalogIds: readonly string[]): Promise<SettlementReceiptSources>;
  /**
   * F2b — marca o logo da filial como retido pelo recibo (merge de `metadata.retainedForManualSettlementReceipt`,
   * preservando as demais chaves) NA MESMA transação do snapshot. Devolve false se o anexo não está disponível
   * (inexistente, apagado ou não armazenado): o recibo então sai sem logo.
   */
  retainReceiptLogo(tenantId: string, attachmentId: string): Promise<boolean>;
  /**
   * B-LEG-M03-08a — lança, NESTA unidade, os dias devidos sem cobrança, com o motor da varredura (mesma tarifa, mesmo
   * teto, mesma cobertura). Se o ato recusar depois, os dias lançados somem com ele.
   */
  postDueDailies(tenantId: string, processId: string, now: Date, actorId?: string): Promise<AccrueProcessResult>;
  /** B-FECHA-BALCAO-QUITACAO-TELA (C1c) — há caixa aberto deste pátio nesta conta? `null` = não dá para dizer (memória). */
  hasOpenCashSession(tenantId: string, yardId: string, accountId: string): Promise<boolean | null>;
  /** B-LEG-M03-08a — o requisito de quitação da liberação em andamento volta a pendente; a autorização não muda. */
  resetDebtsSettledRequirement(tenantId: string, processId: string): Promise<void>;
  /** B-LEI-RETIRADA-QUITADO — quem quitou tudo sai do lote de leilão na MESMA transação (desfaz junto se o ato falhar). */
  withdrawFromAuctionAfterFullSettlement(input: { tenantId: string; processId: string; actorId?: string; occurredAt: Date }): Promise<{ withdrawn: boolean; lotIds: readonly string[] }>;
};

/** Porta da unidade atômica (Prisma: withTenantRls; memória: dublê honesto com journal/undo). */
export interface SettlementUnitRunner {
  /** Ao reabrir custódia, a unidade de memória mantém a trava da origem até concluir ou desfazer o ato. */
  run<T>(tenantId: string, work: (ctx: SettlementUnitContext) => Promise<T>, reopenProcessId?: string): Promise<T>;
  /** Leitura do vencedor FORA da tx abortada (replay × 409 depois do P2002). */
  /** B-LEG-M03-08a — traz, da MESMA leitura, se o ato já foi estornado (repetir uma quitação estornada recusa). */
  peekSettlement(tenantId: string, actorUserId: string, clientActionId: string): Promise<PeekedManualSettlement | undefined>;
  /** Leitura tenant-scoped do snapshot imutável para reimpressão. */
  findSettlementById(tenantId: string, settlementId: string): Promise<StoredManualSettlement | undefined>;
  /** B-LEG-M03-08a — leituras do estorno FORA da unidade (repetição, disputa e leitura do recibo). */
  peekReversal(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredSettlementReversal | undefined>;
  findReversalBySettlement(tenantId: string, settlementId: string): Promise<StoredSettlementReversal | undefined>;
  /** B-LEG-M03-04d — leitura tenant-scoped dos atos de um processo, para a lista de recibos. */
  listSettlementsByProcess(tenantId: string, processId: string): Promise<readonly SettlementReceiptListItem[]>;
}

/** O motor da varredura do próprio serviço. Só a unidade de memória o usa: no banco, o motor é montado na transação. */
export type DailyPoster = SettlementUnitContext["postDueDailies"];
export type SettlementUnitResolver = (postDailies: DailyPoster) => Promise<SettlementUnitRunner>;

// ── B-LEG-M03-03r — unidade de LEITURA de dinheiro de um ator (ledger e memória de cálculo) ─────────────────────
// Processo FOR SHARE → pátio FOR SHARE → ator FOR SHARE → recorte decidido NA transação; a consulta ao ledger
// acontece DENTRO dela, com as travas seguras até a última leitura (nenhuma referência ao ledger sai da unidade).
export interface ChargeLedgerReadPort {
  loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined>;
  listCharges(input: ListChargesInput): Promise<readonly ProcessCharge[]>;
  getEntryComposition(tenantId: string, processId: string): Promise<EntryCompositionReceipt | undefined>;
  findManualChargeByAction(tenantId: string, manualActionId: string): Promise<StoredManualCharge | undefined>;
}

export type ChargeActorReadScope = {
  readonly readLegacyRemovalState?: () => Promise<ChargeStatement["legacyRemovalState"]>;
  readonly charges: ChargeLedgerReadPort;
  readonly yard?: { readonly id: string | null; readonly spots: Pick<YardRepository, "listSpotsByYard"> };
  readonly settlements?: Pick<ManualSettlementStore, "findById">;
  readonly resolveProjectionTariff?: TariffResolver;
  /** Conta somente no pátio do processo desta unidade, após a guarda de escopo. */
  countStuckNfse(now: Date): Promise<number>;
  /** Decide o recorte de pátio do ator sobre o processo travado (404 uniforme fora dele). */
  assertActorInScope(): Promise<void>;
};

export interface ChargeActorReadUnitRunner {
  run<T>(
    actor: ChargeActorContext,
    processId: string,
    notFound: () => ChargeError,
    work: (scope: ChargeActorReadScope) => Promise<T>,
  ): Promise<T>;
}
