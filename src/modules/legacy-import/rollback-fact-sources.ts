import type { LegacyReconciliationResult, Prisma } from "@prisma/client";

import { legacyReconciliationIntegrity } from "./reconciliation.engine.js";
import { getLegacyReconciliationDimensions, readMeasuredVersion } from "./reconciliation.repository.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";
import {
  planAfterOpenCapture,
  type AfterOpenFact,
  type AfterOpenReconciliation,
  type RollbackCapture,
} from "./rollback.service.js";
import type { ResolveAfterOpenRollbackSources } from "./rollback-prisma.repository.js";
import { readConfirmedImpoundDispatches } from "./rollback-dispatch-prisma.js";

type FactTx = Prisma.TransactionClient;

/** Decimal monetário (ex.: "123.45") para centavos inteiros, sem float. */
function decimalToCents(value: { toString(): string }): number {
  const text = value.toString();
  const negative = text.startsWith("-");
  const abs = negative ? text.slice(1) : text;
  const [whole, frac = ""] = abs.split(".");
  const cents = Number(`${whole}${frac.padEnd(2, "0").slice(0, 2)}`);
  const signed = negative ? -cents : cents;
  return Number.isSafeInteger(signed) ? signed : Number.NaN;
}

function custodyFacts(rows: readonly { id: string; occurred_at: Date }[]): AfterOpenFact[] {
  return rows.map(({ id, occurred_at }) => ({
    kind: "custody" as const,
    sourceRef: id,
    occurredAt: occurred_at.toISOString(),
    confirmed: false,
    cents: 0,
    decision: "REENTER_OLD" as const,
  }));
}

function paymentFacts(rows: readonly { id: string; provider_paid_at: Date; gross_cents: bigint }[]): AfterOpenFact[] {
  return rows.map(({ id, provider_paid_at, gross_cents }) => ({
    kind: "payment" as const,
    sourceRef: id,
    occurredAt: provider_paid_at.toISOString(),
    confirmed: true,
    cents: Number(gross_cents),
    decision: "KEEP_ERP_CONFIRMED" as const,
  }));
}

function fiscalFacts(rows: readonly { id: string; confirmed_at: Date | null; total_amount: unknown }[]): AfterOpenFact[] {
  return rows.flatMap(({ id, confirmed_at, total_amount }) => {
    if (!confirmed_at) return [];
    return [{
      kind: "fiscal" as const,
      sourceRef: id,
      occurredAt: confirmed_at.toISOString(),
      confirmed: true,
      cents: decimalToCents(total_amount as { toString(): string }),
      decision: "KEEP_ERP_CONFIRMED" as const,
    }];
  });
}

/** Fonte de fatos pós-abertura (custódia/entrada, pagamento, fiscal) sem o
 * outbox — o outbox é acrescentado pelo empacotador das portas de leitura.
 * Cada consulta repete `tenant_id` e usa a borda inclusiva `>= T0`. Pagamentos
 * e notas confirmados nascem `KEEP_ERP_CONFIRMED` (efeito confirmado nunca é
 * reemitido); o classificador de `rollback.service.ts` veda qualquer replay. */
export async function readCustodyPaymentFiscalFacts(
  tx: FactTx, tenantId: string, t0: string,
): Promise<AfterOpenFact[]> {
  const boundary = new Date(t0);
  const [custody, payments, fiscal] = await Promise.all([
    tx.custodyEvent.findMany({
      where: { tenant_id: tenantId, occurred_at: { gte: boundary } },
      select: { id: true, occurred_at: true },
    }),
    tx.impoundPaymentReceipt.findMany({
      where: { tenant_id: tenantId, is_duplicate: false, provider_paid_at: { gte: boundary } },
      select: { id: true, provider_paid_at: true, gross_cents: true },
    }),
    tx.fiscalDocument.findMany({
      where: { tenant_id: tenantId, confirmed_at: { gte: boundary } },
      select: { id: true, confirmed_at: true, total_amount: true },
    }),
  ]);
  return [...custodyFacts(custody), ...paymentFacts(payments), ...fiscalFacts(fiscal)];
}

/** Coletor completo pós-T0: custódia/entrada, pagamento, fiscal e outbox
 * confirmada. Usado pela prova `-db` de captura inclusiva. */
export async function readAfterOpenFacts(tx: FactTx, tenantId: string, t0: string): Promise<AfterOpenFact[]> {
  const [facts, dispatches] = await Promise.all([
    readCustodyPaymentFiscalFacts(tx, tenantId, t0),
    readConfirmedImpoundDispatches(tx, tenantId, t0),
  ]);
  return [...facts, ...dispatches];
}

/** Reconstrói um `LegacyReconciliationReport` íntegro e `ready` a partir das
 * linhas persistidas de `legacy_reconciliation_result` (a fonte REAL que o
 * plano manda). Só devolve relatório quando a versão tem todas as dimensões,
 * todas no mesmo digest, status `ready` e a integridade recalculada bate.
 * Retorna `undefined` para qualquer relatório incompleto, bloqueado ou
 * adulterado — a recusa vira `legacy_rollback_reconciliation_pending`. */
function rebuildReadyReport(
  rows: readonly LegacyReconciliationResult[], batchId: string,
): LegacyReconciliationReport | undefined {
  if (rows.length === 0) return undefined;
  const first = rows[0]!;
  const { version } = readMeasuredVersion(first.report_version);
  const dimensions = getLegacyReconciliationDimensions(version);
  if (!dimensions) return undefined;
  const sameDigest = rows.every((row) => row.integrity_sha256 === first.integrity_sha256);
  const complete = dimensions.length === rows.length && dimensions.every((dimension) =>
    rows.some((row) => row.dimension === dimension));
  if (!sameDigest || !complete) return undefined;
  if (!rows.every((row) => row.status === "ready" || row.status === "ok")) return undefined;

  const dataByDimension = Object.fromEntries(rows.map((row) => {
    const result = row.result as { data?: unknown } | null;
    return [row.dimension, result?.data];
  }));
  const unsigned: Record<string, unknown> = {
    version,
    batchId,
    status: "ready",
    ...(Object.fromEntries(dimensions.map((dimension) => [dimension, dataByDimension[dimension]]))),
    blockers: [],
  };
  if (legacyReconciliationIntegrity(unsigned) !== first.integrity_sha256) return undefined;
  return { ...unsigned, integritySha256: first.integrity_sha256 } as unknown as LegacyReconciliationReport;
}

/** Leitura REAL da conciliação + reativação para a finalização pós-abertura. A
 * reativação relê os fatos desde T0 na mesma unidade RLS e recalcula a captura:
 * contar/digest idênticos ao da captura guardada provam que nenhum fato foi
 * perdido entre a captura e a finalização (`sameReactivation`). */
async function readRealAfterOpenReconciliation(
  tx: FactTx, scope: { readonly tenantId: string; readonly importBatchId: string; readonly rollbackId: string },
  capture: RollbackCapture,
): Promise<AfterOpenReconciliation | undefined> {
  const rows = await tx.legacyReconciliationResult.findMany({
    where: { tenant_id: scope.tenantId, import_batch_id: scope.importBatchId },
    orderBy: [{ report_version: "asc" }, { dimension: "asc" }],
  });
  if (rows.length === 0) return undefined;

  // Uma versão completa e pronta basta; agrupamos para não misturar versões. Se o lote foi remedido,
  // só vale a última medição: uma anterior pronta não encobre a última com diferença.
  const latest = Math.max(...rows.map((row) => readMeasuredVersion(row.report_version).measurement));
  const byVersion = new Map<string, LegacyReconciliationResult[]>();
  for (const row of rows) {
    if (readMeasuredVersion(row.report_version).measurement !== latest) continue;
    const group = byVersion.get(row.report_version);
    if (group) group.push(row);
    else byVersion.set(row.report_version, [row]);
  }
  let report: LegacyReconciliationReport | undefined;
  let measuredAt: Date | undefined;
  for (const [, group] of [...byVersion.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ready = rebuildReadyReport(group, scope.importBatchId);
    if (ready) {
      report = ready;
      measuredAt = new Date(group.reduce((latest, row) => row.updated_at > latest ? row.updated_at : latest, group[0]!.updated_at));
      break;
    }
  }
  if (!report || !measuredAt) return undefined;

  const [state] = await tx.$queryRaw<Array<{ t0: string | null }>>`
    SELECT t0 FROM public.legacy_cutover_states WHERE tenant_id = ${scope.tenantId}::uuid AND is_current`;
  const t0 = state?.t0;
  if (!t0) return undefined;

  try {
    const reactivated = planAfterOpenCapture(scope, t0, await readAfterOpenFacts(tx, scope.tenantId, t0));
    return {
      tenantId: scope.tenantId,
      importBatchId: scope.importBatchId,
      rollbackId: scope.rollbackId,
      captureDigest: capture.captureDigest,
      reportRef: report.integritySha256,
      report,
      measuredAt,
      reactivation: {
        before: { count: capture.factRefs.length, digest: capture.captureDigest },
        after: { count: reactivated.factRefs.length, digest: reactivated.captureDigest },
      },
    };
  } catch {
    // Reativação divergente (fato novo/sumido ou horário desconhecido) mantém a
    // finalização bloqueada — não vira erro 500.
    return undefined;
  }
}

/** Resolução de fontes para o serviço Prisma da volta. A leitura de fatos e a
 * conciliação são REAIS (leem o banco). A revalidação da alçada viva e a
 * confirmação técnica de reentrada permanecem fail-closed: a fonte durável
 * dessas autoridades (marca viva do grupo + papel corrente dos carimbadores +
 * confirmação do responsável técnico) pertence à infraestrutura de autoridade
 * do M14-10/M14-11 ainda não ligada; enquanto isso a rota responde com motivos
 * explícitos (`legacy_rollback_not_approved`), nunca com aprovação. */
export const resolvePrismaAfterOpenFacts: ResolveAfterOpenRollbackSources = (tx, scope) => ({
  readFacts: (t0) => readCustodyPaymentFiscalFacts(tx, scope.tenantId, t0),
  verifyDrain: async () => true,
  revalidateApprovals: async () => false,
  verifyReentry: async () => false,
  readReconciliation: (capture) => readRealAfterOpenReconciliation(tx, scope, capture),
});