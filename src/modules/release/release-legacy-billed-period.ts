import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../legacy-archive/legacy-archive-promotion.types.js";
import { ReleaseError } from "./release.types.js";

export type LegacyBilledPeriodStatus = "not_applicable" | "pending" | "confirmed" | "divergent";

export type LegacyBilledPeriodResult = {
  readonly applies: boolean;
  readonly status: LegacyBilledPeriodStatus;
  readonly checkedAt: Date | null;
  readonly legacyBilledThrough: Date | null;
  // Resposta sobre as OUTRAS cobranças do antigo (reboque, taxas). Ausente quando não há registro; nunca sai no contrato.
  readonly otherCharges?: string | null;
};

export type ReleaseLegacyBilledPeriodPort = (
  tenantId: string,
  processId: string,
) => Promise<LegacyBilledPeriodResult>;

type LegacyBilledPeriodDecisionInput = {
  readonly legacyMapped: boolean;
  readonly promotedFromArchive: boolean;
  readonly latest: {
    readonly status: string;
    readonly checkedAt: Date;
    readonly legacyBilledThrough: Date | null;
    readonly otherCharges: string | null;
    readonly recordedAt?: Date; // `created_at` do registro (relógio do banco)
  } | null;
};

export function decideLegacyBilledPeriod(input: LegacyBilledPeriodDecisionInput): LegacyBilledPeriodResult {
  const legacyOrigin = input.legacyMapped || input.promotedFromArchive;
  if (!legacyOrigin) {
    return { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null };
  }
  if (input.latest === null) {
    return { applies: true, status: "pending", checkedAt: null, legacyBilledThrough: null };
  }
  // "Conferido" sem a resposta sobre as outras cobranças do antigo conta como pendente (falha fechada).
  const answered = input.latest.otherCharges !== null;
  const status = (input.latest.status === "confirmed" && answered) || input.latest.status === "divergent"
    ? input.latest.status
    : "pending";
  return {
    applies: true,
    status,
    checkedAt: input.latest.checkedAt,
    legacyBilledThrough: input.latest.legacyBilledThrough,
    otherCharges: input.latest.otherCharges,
  };
}

export type LegacyRemovalState = "not_applicable" | "unconfirmed" | "needs_correction" | "settled_in_legacy";

export function legacyRemovalState(result: LegacyBilledPeriodResult): LegacyRemovalState {
  if (!result.applies) return "not_applicable";
  if (result.status !== "confirmed") return "unconfirmed";
  if (result.legacyBilledThrough === null) return "needs_correction";
  return "settled_in_legacy";
}

// O antigo cobrou e recebeu TUDO o que o veículo devia: a liberação pode sair sem cobrança nova no ERP. "Nada cobrado"
// (sem data) e "há outras cobranças em aberto" continuam exigindo cobrança lançada; diária esperada também.
export function isLegacyPaidInFull(result: LegacyBilledPeriodResult, expectedDailyCount: number): boolean {
  return result.applies
    && result.status === "confirmed"
    && result.legacyBilledThrough !== null
    && result.otherCharges === "none"
    && expectedDailyCount === 0;
}

// B-PAGOU-PARA-DIARIA (F2) — quem já pagou TUDO no sistema antigo para de gerar diária.
/** Data de pagamento do veículo no antigo, só o dia. "0000-00-00" é o vazio do banco de origem; dia que não existe também. */
export function parseLegacyPaidOn(value: unknown): string | null {
  const day = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2})/.exec(value.trim())?.[1] : undefined;
  if (!day) return null;
  const time = Date.parse(`${day}T00:00:00.000Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === day ? day : null; // LEGACY_PAID_ON_REAL_DAY
}

export type LegacyPaidOnIssue = "invalid" | "future";

/** A data que vale como pagamento, ou por que ela não serve. `referenceDay` = dia da conferência (ou hoje, antes dela). */
export function checkLegacyPaidOn(value: unknown, referenceDay: string): { readonly day: string | null; readonly issue: LegacyPaidOnIssue | null } {
  const day = parseLegacyPaidOn(value);
  if (day === null) {
    const empty = typeof value !== "string" || value.trim() === "" || value.trim().startsWith("0000-00-00");
    return { day: null, issue: empty ? null : "invalid" };
  }
  return day > referenceDay ? { day: null, issue: "future" } : { day, issue: null };
}

/** O dia em que a conta para: o maior entre o último dia cobrado e o do pagamento. Nulo = o antigo não diz que recebeu tudo. */
export function legacyPaidStopDay(
  latest: { readonly through: string | null; readonly otherCharges: string | null },
  paidOn: string | null,
): string | null {
  if (latest.through === null || paidOn === null) return null;
  if (latest.otherCharges !== "none") return null; // LEGACY_PAID_STOP_NONE_ONLY
  return paidOn > latest.through ? paidOn : latest.through; // LEGACY_PAID_STOP_MAX
}

// Parada que o cadastro antigo e a conferência sustentam. Falta confirmar com o livro do ERP (confirmLegacyPaidStop).
export type LegacyPaidStopCandidate = {
  readonly day: string;
  readonly paidOn: string;
  readonly checkedAt: Date; // hora do serviço: a mesma régua do `settled_at` das cobranças
  readonly recordedAt?: Date; // hora do banco: a mesma régua do `created_at` delas; ausente = todas as linhas contam
};

export function legacyPaidStopCandidate(
  latest: { readonly through: string | null; readonly otherCharges: string | null; readonly checkedAt: Date; readonly recordedAt?: Date },
  paidOnText: unknown,
): LegacyPaidStopCandidate | null {
  const paidOn = parseLegacyPaidOn(paidOnText);
  const day = legacyPaidStopDay(latest, paidOn);
  if (day === null || paidOn === null) return null;
  return { day, paidOn, checkedAt: latest.checkedAt, ...(latest.recordedAt ? { recordedAt: latest.recordedAt } : {}) };
}

// Base da diária de um processo do antigo: hold = parada até "conferido" com resposta; through = último dia cobrado;
// paidStopCandidate = pagou tudo no antigo (quem lê o livro confirma).
export type LegacyChargeBasis = {
  readonly hold: boolean;
  readonly through: string | null;
  readonly paidStopCandidate: LegacyPaidStopCandidate | null;
};

export function decideLegacyChargeBasis(
  legacyMapped: number,
  latest: LegacyBilledPeriodDecisionInput["latest"],
  paidOnText: string | null = null,
): LegacyChargeBasis | null {
  // A origem inclui mapa da carga e promoção do arquivo.
  if (legacyMapped === 0) return null; // LEGACY_BASIS_ORIGIN
  const result = decideLegacyBilledPeriod({ legacyMapped: true, promotedFromArchive: false, latest });
  const hold = result.status !== "confirmed";
  // Coluna DATE: a data sai como texto, sem fuso.
  const billedThrough = result.legacyBilledThrough?.toISOString().slice(0, 10) ?? null;
  const mayStop = latest !== null && !hold; // LEGACY_PAID_STOP_CONFIRMED
  return {
    hold,
    through: hold ? null : billedThrough,
    paidStopCandidate: mayStop
      ? legacyPaidStopCandidate({ through: billedThrough, otherCharges: latest.otherCharges, checkedAt: latest.checkedAt, recordedAt: latest.recordedAt }, paidOnText)
      : null,
  };
}

// CA-13 (J2-03) — dia comprovadamente pago no sistema antigo nunca volta a ser devido. A decisão vigente pode ter
// ficado em "nada cobrado" (through nulo) depois de uma recarga que traz um recibo positivo; o recibo em vigor é o
// piso da cobertura diária. Lê direto a evidência `conferencia_evidencia` do processo (mesma origem lida pelo lote).
async function readLegacyReceiptThroughTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ payload: Prisma.JsonValue }>>`
    SELECT hr.payload AS payload
    FROM impound_processes page
    JOIN legacy_record_maps lrm ON lrm.tenant_id = page.tenant_id AND lrm.source_system = 'patio_legacy'
      AND lrm.source_table = 'veiculos' AND lrm.target_model = 'ImpoundProcess' AND lrm.target_id = page.id
    JOIN historical_records hr ON hr.tenant_id = page.tenant_id AND hr.source_table = 'conferencia_evidencia'
      AND hr.source_key = lrm.source_key AND hr.payload_schema_version = 'conferencia_evidencia@1'
    WHERE page.tenant_id = ${tenantId}::uuid AND page.id = ${processId}::uuid
    ORDER BY hr.imported_at DESC
    LIMIT 1
  `;
  const payload = rows[0]?.payload;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const receipt = (payload as Record<string, unknown>).batchReceipt;
  if (receipt === null || typeof receipt !== "object" || Array.isArray(receipt)) return null;
  const fields = receipt as Record<string, unknown>;
  // Recibo em zero não prova pagamento: não serve de piso. Um valor positivo menor que R$ 1 (ex.: cinco diárias
  // quitadas por R$ 0,95) prova pagamento do mesmo jeito; o mínimo de R$ 1 não pode apagar prova de dia pago (J3-01).
  if (typeof fields.settledAmount === "string" && fields.settledAmount !== "0.00"
      && /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(fields.settledAmount) && typeof fields.billedThrough === "string") {
    return parseLegacyPaidOn(fields.billedThrough);
  }
  return null;
}

export async function readLegacyChargeBasisTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyChargeBasis | null> {
  const mapped = await countLegacyMapTx(tx, tenantId, processId);
  const promoted = mapped === 0 ? await tx.historicalLink.count({ where: { tenant_id: tenantId, target_entity_id: processId, target_entity_type: PROMOTION_TARGET_ENTITY_TYPE, relation: PROMOTION_LINK_RELATION } }) : 0;
  const legacyMapped = mapped + promoted;
  const latest = legacyMapped === 0 ? null : await readLatestCheckTx(tx, tenantId, processId);
  let basis = decideLegacyChargeBasis(legacyMapped, latest);
  if (basis === null) return null;
  // A data do antigo só é lida quando o resto já vale: a varredura não ganha uma consulta por processo.
  const paidOn = latest !== null && basis.through !== null && latest.otherCharges === "none"
    ? await readLegacyPaidOnTx(tx, tenantId, processId) : null; // LEGACY_PAID_ON_READ_ONLY_IF_NEEDED
  if (paidOn !== null) basis = decideLegacyChargeBasis(legacyMapped, latest, paidOn);
  // O recibo vigente só alarga `through` (cobertura diária), nunca vira parada de pagamento ("quitou tudo").
  if (!basis.hold) {
    const receiptThrough = await readLegacyReceiptThroughTx(tx, tenantId, processId);
    if (receiptThrough !== null && (basis.through === null || receiptThrough > basis.through)) {
      basis = { ...basis, through: receiptThrough };
    }
  }
  return basis;
}

type LegacyAuctionFacts = {
  readonly billed: LegacyBilledPeriodResult;
  readonly basis: LegacyChargeBasis | null;
};

export async function readLegacyAuctionFacts(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processIds: readonly string[],
  includePaidBasis = false,
): Promise<ReadonlyMap<string, LegacyAuctionFacts>> {
  if (processIds.length === 0) return new Map();
  const [maps, links, checks] = await Promise.all([
    tx.legacyRecordMap.findMany({ where: {
      tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos",
      target_model: "ImpoundProcess", target_id: { in: [...processIds] },
    }, select: { target_id: true } }),
    tx.historicalLink.findMany({ where: {
      tenant_id: tenantId, target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
      relation: PROMOTION_LINK_RELATION, target_entity_id: { in: [...processIds] },
    }, select: { target_entity_id: true } }),
    tx.legacyBilledPeriodCheck.findMany({ where: {
      tenant_id: tenantId, impound_process_id: { in: [...processIds] },
    }, orderBy: { seq: "desc" }, distinct: ["impound_process_id"] }),
  ]);
  const mapped = new Set(maps.map((row) => row.target_id));
  const promoted = new Set(links.map((row) => row.target_entity_id));
  const latestByProcess = new Map(checks.map((row) => [row.impound_process_id, row]));
  const paidIds = includePaidBasis ? processIds.filter((id) => {
    const row = latestByProcess.get(id);
    return (mapped.has(id) || promoted.has(id)) && row?.status === "confirmed"
      && row.other_charges === "none" && row.legacy_billed_through !== null;
  }) : [];
  const payments = paidIds.length === 0 ? [] : await tx.$queryRaw<Array<{ process_id: string; paid_on: string | null }>>`
    WITH page AS (
      SELECT id, tenant_id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${paidIds}::uuid[])
    )
    SELECT * FROM (${legacyPaidOnOfPageSql()}) paid
  `;
  const paidOn = new Map(payments.map((row) => [row.process_id, row.paid_on]));
  return new Map(processIds.map((id) => {
    const row = latestByProcess.get(id);
    const latest = row ? {
      status: row.status, checkedAt: row.checked_at, otherCharges: row.other_charges,
      legacyBilledThrough: row.legacy_billed_through, recordedAt: row.created_at,
    } : null;
    const legacyMapped = mapped.has(id);
    const promotedFromArchive = promoted.has(id);
    return [id, {
      billed: decideLegacyBilledPeriod({ legacyMapped, promotedFromArchive, latest }),
      basis: decideLegacyChargeBasis(Number(legacyMapped || promotedFromArchive), latest, paidOn.get(id)),
    }];
  }));
}

// A MESMA leitura para o motor, a revisão e o registro; a fila usa o mesmo fragmento. Devolve o texto como está no antigo.
export async function readLegacyPaidOnTx(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<string | null> {
  const paid = await tx.$queryRaw<Array<{ paid_on: string | null }>>`
    WITH page AS (SELECT ip.id, ip.tenant_id FROM impound_processes ip WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid)
    SELECT paid.paid_on FROM (${legacyPaidOnOfPageSql()}) paid
  `;
  return paid[0]?.paid_on ?? null;
}

// Só a data de pagamento sai do cadastro antigo. "ve_valor_pago" é o valor do leilão e não é lido.
// Junta de uma vez os veículos de `page` (id e tenant_id), e só eles: pelo mapa da carga ou pelo vínculo do arquivo. São dois
// ramos, e não um OR, porque cada um entra pelo seu índice; com o OR o banco relia o arquivo inteiro a cada linha da fila.
export function legacyPaidOnOfPageSql(): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT ON (found.process_id) found.process_id, found.paid_on FROM (
      SELECT page.id AS process_id, hr.id, hr.imported_at, hr.payload ->> 've_data_pagto' AS paid_on FROM page
      JOIN legacy_record_maps lrm ON lrm.tenant_id = page.tenant_id AND lrm.source_system = 'patio_legacy'
        AND lrm.source_table = 'veiculos' AND lrm.target_model = 'ImpoundProcess' AND lrm.target_id = page.id
      JOIN historical_records hr ON hr.tenant_id = page.tenant_id AND hr.source_table = 'veiculos' AND hr.source_key = lrm.source_key
      UNION ALL
      SELECT page.id, hr.id, hr.imported_at, hr.payload ->> 've_data_pagto' FROM page
      JOIN historical_links hl ON hl.tenant_id = page.tenant_id AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
        AND hl.relation = ${PROMOTION_LINK_RELATION} AND hl.target_entity_id = page.id
      JOIN historical_records hr ON hr.tenant_id = page.tenant_id AND hr.source_table = 'veiculos' AND hr.id = hl.historical_record_id
    ) found ORDER BY found.process_id, found.imported_at DESC, found.id`;
}

// Alguém já respondeu aqui sobre as outras cobranças do antigo? A carga F11b chama isto e PULA o processo respondido
// (P-F11B-RESPEITA-CONFERENCIA). Vale qualquer registro com resposta: o que foi lançado continua no livro mesmo que o
// registro seguinte seja "divergente".
export async function legacyOtherChargesAnsweredTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<boolean> {
  const answered = await tx.legacyBilledPeriodCheck.count({
    where: { tenant_id: tenantId, impound_process_id: processId, other_charges: { not: null } },
  });
  return answered > 0;
}

function countLegacyMapTx(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<number> {
  return tx.legacyRecordMap.count({
    where: {
      tenant_id: tenantId,
      source_system: "patio_legacy",
      source_table: "veiculos",
      target_model: "ImpoundProcess",
      target_id: processId,
    },
  });
}

async function readLatestCheckTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyBilledPeriodDecisionInput["latest"]> {
  const latest = await tx.legacyBilledPeriodCheck.findFirst({
    where: { tenant_id: tenantId, impound_process_id: processId },
    orderBy: { seq: "desc" },
  });
  return latest ? {
    status: latest.status,
    checkedAt: latest.checked_at,
    legacyBilledThrough: latest.legacy_billed_through,
    otherCharges: latest.other_charges,
    recordedAt: latest.created_at,
  } : null;
}

export async function readLegacyBilledPeriodTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyBilledPeriodResult> {
  const [legacyMapped, promotedFromArchive, latest] = await Promise.all([
    countLegacyMapTx(tx, tenantId, processId),
    tx.historicalLink.count({
      where: {
        tenant_id: tenantId,
        target_entity_id: processId,
        target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
        relation: PROMOTION_LINK_RELATION,
      },
    }),
    readLatestCheckTx(tx, tenantId, processId),
  ]);
  return decideLegacyBilledPeriod({
    legacyMapped: legacyMapped > 0,
    promotedFromArchive: promotedFromArchive > 0,
    latest,
  });
}

// O chamador de escrita mantém a trava do processo durante a leitura e até o fim do lançamento.
export async function readLegacyRemovalStateTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyRemovalState | "already_charged"> {
  const result = await readLegacyBilledPeriodTx(tx, tenantId, processId);
  const hasRemovalLine = result.status === "confirmed" && await tx.processCharge.count({
    where: { tenant_id: tenantId, process_id: processId, kind: "REMOVAL" },
  }) > 0;
  return hasRemovalLine ? "already_charged" : legacyRemovalState(result);
}

export async function assertLegacyBilledPeriodConfirmedTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  _gesture: "start" | "consume",
): Promise<LegacyBilledPeriodResult> {
  let result: LegacyBilledPeriodResult;
  try {
    result = await readLegacyBilledPeriodTx(tx, tenantId, processId);
  } catch {
    throw unavailableError();
  }
  if (result.applies && result.status !== "confirmed") {
    throw unconfirmedError();
  }
  return result;
}

export function createPrismaLegacyBilledPeriodReader(client: PrismaClient): ReleaseLegacyBilledPeriodPort {
  return (tenantId, processId) => withTenantRls(
    client,
    tenantId,
    (tx) => readLegacyBilledPeriodTx(tx, tenantId, processId),
  ).catch(() => { throw unavailableError(); });
}

export function unavailableError(): ReleaseError {
  return new ReleaseError(
    503,
    "RELEASE_LEGACY_CHECK_UNAVAILABLE",
    "legacy_billed_period_unavailable",
    "Legacy billed period confirmation is unavailable.",
  );
}

export function unconfirmedError(): ReleaseError {
  return new ReleaseError(
    409,
    "RELEASE_GUARD_FAILED",
    "legacy_billed_period_unconfirmed",
    "The legacy billed period must be confirmed before release.",
  );
}
