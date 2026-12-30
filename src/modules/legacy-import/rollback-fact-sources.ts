import type { LegacyReconciliationResult, Prisma } from "@prisma/client";

import { legacyIssueKeyRef } from "./legacy-import-issues.service.js";
import { legacyReconciliationIntegrity } from "./reconciliation.engine.js";
import { getLegacyReconciliationDimensions, readMeasuredVersion } from "./reconciliation.repository.js";
import type { LegacyReconciliationReport, LegacyReconciliationSnapshot } from "./reconciliation.types.js";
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

type Scope = { readonly tenantId: string; readonly importBatchId: string; readonly rollbackId: string };

/** Refaz a captura com o que está gravado agora, pela mesma leitura que a captura usou. */
async function rereadCapture(
  tx: FactTx, scope: Scope, readFacts: (t0: string) => Promise<readonly AfterOpenFact[]>,
) {
  const [state] = await tx.$queryRaw<Array<{ t0: string | null }>>`
    SELECT t0 FROM public.legacy_cutover_states WHERE tenant_id = ${scope.tenantId}::uuid AND is_current`;
  return state?.t0 ? planAfterOpenCapture(scope, state.t0, await readFacts(state.t0)) : undefined;
}

/** Só as contagens guardadas pela carga podem ser relidas; dinheiro, fiscal, mídia e geografia não têm chave aqui. */
function hasOnlyCounts({ money, fiscal, media, parity, geography }: LegacyReconciliationReport): boolean {
  return money.uniqueSettlements === 0 && !money.m03 && fiscal.groups.length === 0 && media.references === 0 &&
    parity.length === 0 && geography === undefined;
}

/** Linhas da origem que o banco ainda sustenta: o acervo gravado e as que ficaram só na espera. */
async function readKeptKeys(tx: FactTx, { tenantId, importBatchId }: Scope, sourceTable: string) {
  const batch = { tenant_id: tenantId, import_batch_id: importBatchId };
  const issues = await tx.legacyImportIssue.findMany({
    where: { ...batch, source_table: sourceTable }, select: { source_key_ref: true },
  });
  const preserved: string[] = [];
  const archivedRefs = new Set<string>();
  if (sourceTable === "veiculos_itens") {
    // Os itens não têm linha própria: ficam dentro do veículo do leilão.
    const vehicles = await tx.historicalRecord.findMany({
      where: { ...batch, source_table: "leilao_veiculos" }, select: { payload: true },
    });
    const items = vehicles.flatMap(({ payload }) => (payload as { veiculos_itens?: { vei_id: string }[] } | null)?.veiculos_itens ?? []);
    // O mesmo veículo em dois leilões repete os itens dele.
    preserved.push(...new Set(items.map(({ vei_id }) => vei_id)));
  } else {
    const records = await tx.historicalRecord.findMany({
      where: { ...batch, source_table: sourceTable }, select: { source_system: true, source_key: true },
    });
    for (const { source_system, source_key } of records) {
      preserved.push(source_key);
      // A pendência cita a linha pela chave ou pelo resumo dela, conforme o importador.
      archivedRefs.add(source_key).add(legacyIssueKeyRef(source_system, sourceTable, source_key));
    }
  }
  const held = [...new Set(issues.map(({ source_key_ref }) => source_key_ref))].filter((ref) => !archivedRefs.has(ref));
  return { preserved, held };
}

/**
 * Mede a organização agora, contra o banco: cada linha que a carga contou na origem continua no acervo ou na
 * espera, e cada fato da captura continua gravado, com o mesmo total. Nada chega digitado. Sem o relatório
 * íntegro da carga, ou com dimensão que não dá para reler, não há medição e a volta segue pendente.
 */
async function measureRealReconciliation(
  tx: FactTx, scope: Scope, capture: RollbackCapture, readFacts: (t0: string) => Promise<readonly AfterOpenFact[]>,
): Promise<LegacyReconciliationSnapshot | undefined> {
  const rows = await tx.legacyReconciliationResult.findMany({
    where: { tenant_id: scope.tenantId, import_batch_id: scope.importBatchId },
    orderBy: [{ report_version: "asc" }, { dimension: "asc" }],
  });
  const byVersion = new Map<string, LegacyReconciliationResult[]>();
  for (const row of rows) {
    const { version, measurement } = readMeasuredVersion(row.report_version);
    // A base é sempre a carga: uma remedição não serve de origem para a próxima.
    if (measurement === 0 && getLegacyReconciliationDimensions(version)) {
      byVersion.set(version, [...(byVersion.get(version) ?? []), row]);
    }
  }
  const loaded = [...byVersion.values()].map((group) => rebuildReadyReport(group, scope.importBatchId));
  if (loaded.length === 0 || !loaded.every((report) => report !== undefined && hasOnlyCounts(report))) return undefined;

  const expected = new Map<string, number>();
  for (const { sourceTable, sourceCount } of loaded.flatMap((report) => report!.counts.tables)) {
    // A carga divide cada tabela do leilão em recortes; relidos, eles voltam a ser uma tabela só.
    const name = /^m06:([^:]+):[^:]+$/.exec(sourceTable)?.[1] ?? sourceTable;
    expected.set(name, (expected.get(name) ?? 0) + sourceCount);
  }
  const reread = await rereadCapture(tx, scope, readFacts);
  if (!reread) return undefined;
  const tables: LegacyReconciliationSnapshot["tables"] = [];
  for (const [sourceTable, sourceCount] of expected) {
    const { preserved, held } = await readKeptKeys(tx, scope, sourceTable);
    const kept = [...preserved, ...held];
    // A carga guarda a quantidade, não as chaves: o que falta ou sobra aparece como diferença de contagem.
    const missing = Array.from({ length: Math.max(0, sourceCount - kept.length) }, (_, index) => `missing:${index}`);
    tables.push({
      sourceTable, sourceKeys: [...kept.slice(0, sourceCount), ...missing], preservedKeys: preserved, heldKeys: held, structureOnlyKeys: [],
    });
  }
  tables.push({
    sourceTable: "rollback_facts", sourceKeys: [...capture.factRefs], preservedKeys: [...reread.factRefs], heldKeys: [], structureOnlyKeys: [],
  });
  return {
    batchId: scope.importBatchId, tables, money: [], fiscal: [], media: [],
    parity: [{ reportCode: "rollback_total", sourceCents: String(capture.totalCents), targetCents: String(reread.totalCents) }],
  };
}

/** Completa as fontes da volta com a conciliação medida e relida no banco, sobre os mesmos fatos da captura. */
export function withPrismaReconciliation(resolve: ResolveAfterOpenRollbackSources): ResolveAfterOpenRollbackSources {
  return (tx, scope, actorUserId) => {
    const sources = resolve(tx, scope, actorUserId);
    const readFacts = async (t0: string) => [
      ...await sources.readFacts(t0), ...await readConfirmedImpoundDispatches(tx, scope.tenantId, t0),
    ];
    return {
      ...sources,
      measureReconciliation: (capture) => measureRealReconciliation(tx, scope, capture, readFacts),
      // A conferência trazida de fora, quando existir, prevalece sobre a relida aqui.
      readReconciliation: async (capture) =>
        await sources.readReconciliation(capture) ?? await readRealAfterOpenReconciliation(tx, scope, capture, readFacts),
    };
  };
}

/** Leitura REAL da conciliação + reativação para a finalização pós-abertura. A
 * reativação relê os fatos desde T0 na mesma unidade RLS e recalcula a captura:
 * contar/digest idênticos ao da captura guardada provam que nenhum fato foi
 * perdido entre a captura e a finalização (`sameReactivation`). */
async function readRealAfterOpenReconciliation(
  tx: FactTx, scope: { readonly tenantId: string; readonly importBatchId: string; readonly rollbackId: string },
  capture: RollbackCapture, readFacts: (t0: string) => Promise<readonly AfterOpenFact[]>,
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

  try {
    const reactivated = await rereadCapture(tx, scope, readFacts);
    if (!reactivated) return undefined;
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
  readReconciliation: (capture) => readRealAfterOpenReconciliation(
    tx, scope, capture, (t0) => readAfterOpenFacts(tx, scope.tenantId, t0),
  ),
});