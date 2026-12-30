import { createHash } from "node:crypto";

import type { LegacyReconciliationResult, Prisma } from "@prisma/client";

import { FINANCIAL_TITLE_STATUSES } from "../financial-titles/financial-title.types.js";
import { legacyIssueKeyRef } from "./legacy-import-issues.service.js";
import { legacyReconciliationIntegrity, m04MoneyGroupKey } from "./reconciliation.engine.js";
import { getLegacyReconciliationDimensions, readMeasuredVersion } from "./reconciliation.repository.js";
import { LEGACY_RECONCILIATION_M04_VERSION } from "./reconciliation.types.js";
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

/** Relatório da carga reconstituído das linhas: forma legada (contagens, dinheiro agregado…)
 * ou forma financeira M04 (dinheiro por grupo, em centavos). */
type RebuiltLoadReport =
  | { readonly shape: "legacy"; readonly report: LegacyReconciliationReport }
  | { readonly shape: "m04"; readonly money: unknown };

/** Reconstrói um relatório íntegro e `ready` a partir das linhas persistidas de
 * `legacy_reconciliation_result` (a fonte REAL que o plano manda). Só devolve relatório quando a
 * versão tem todas as dimensões, todas no mesmo digest, status `ready` e a integridade recalculada
 * bate — cada forma pelo selo com que a carga a gravou (a M04 sela {version,status,census,money},
 * sem batchId; a dimensão `parity` da M04 guarda o censo). Retorna `undefined` para qualquer
 * relatório incompleto, bloqueado ou adulterado — a recusa vira `legacy_rollback_reconciliation_pending`. */
function rebuildReadyReport(
  rows: readonly LegacyReconciliationResult[], batchId: string,
): RebuiltLoadReport | undefined {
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
  if (version === LEGACY_RECONCILIATION_M04_VERSION) {
    const unsignedM04 = { version, status: "ready", census: dataByDimension["parity"], money: dataByDimension["money"] };
    if (legacyReconciliationIntegrity(unsignedM04) !== first.integrity_sha256) return undefined;
    return { shape: "m04", money: dataByDimension["money"] };
  }
  const unsigned: Record<string, unknown> = {
    version,
    batchId,
    status: "ready",
    ...(Object.fromEntries(dimensions.map((dimension) => [dimension, dataByDimension[dimension]]))),
    blockers: [],
  };
  if (legacyReconciliationIntegrity(unsigned) !== first.integrity_sha256) return undefined;
  return {
    shape: "legacy",
    report: { ...unsigned, integritySha256: first.integrity_sha256 } as unknown as LegacyReconciliationReport,
  };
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

/** No relatório LEGADO só as contagens guardadas pela carga podem ser relidas; o dinheiro composto
 * pela carga financeira mora no relatório M04 (por grupo, em centavos) e é remedido por
 * `remeasureLotMoney`. Dinheiro legado (assentamentos/m03), fiscal, mídia e geografia não têm
 * chave por grupo aqui — seguem indisponíveis, nunca aprovados. */
function hasOnlyCounts({ money, fiscal, media, parity, geography }: LegacyReconciliationReport): boolean {
  return money.uniqueSettlements === 0 && !money.m03 && fiscal.groups.length === 0 && media.references === 0 &&
    parity.length === 0 && geography === undefined;
}

type M04BaselineGroup = { readonly targetCents: bigint; readonly targetCount: number };

/** O dinheiro POR GRUPO que a carga mediu no ERP (totais do relatório m04_money_parity@1):
 * centavos inteiros do lado alvo e a contagem de efeitos do grupo. Qualquer forma fora da régua
 * da carga devolve `undefined` — sem linha de base não há remedição (indisponível, nunca aprovado). */
function m04MoneyBaseline(money: unknown): Map<string, M04BaselineGroup> | undefined {
  if (!money || typeof money !== "object") return undefined;
  const { version, status, totals } = money as { version?: unknown; status?: unknown; totals?: unknown };
  if (version !== "m04_money_parity@1" || status !== "ready" || !Array.isArray(totals) || totals.length === 0) return undefined;
  const baseline = new Map<string, M04BaselineGroup>();
  for (const row of totals) {
    if (!row || typeof row !== "object") return undefined;
    const { group, targetCents, targetCount } = row as { group?: unknown; targetCents?: unknown; targetCount?: unknown };
    if (typeof group !== "string" || typeof targetCents !== "string" || !/^\d+$/.test(targetCents)) return undefined;
    if (typeof targetCount !== "number" || !Number.isSafeInteger(targetCount) || targetCount < 0) return undefined;
    if (baseline.has(group)) return undefined;
    baseline.set(group, { targetCents: BigInt(targetCents), targetCount });
  }
  return baseline;
}

type LotTitleRow = {
  readonly id: string; readonly account_id: string | null; readonly currency: string; readonly status: string;
  readonly competencia: string; readonly amount: { toString(): string }; readonly paid_amount: { toString(): string };
};
type LotEntryRow = {
  readonly id: string; readonly title_id: string | null; readonly account_id: string; readonly currency: string;
  readonly competencia: string; readonly amount: { toString(): string }; readonly reversal_of: string | null;
};
type MoneyRemeasure = {
  readonly parity: { reportCode: string; sourceCents: string; targetCents: string }[];
  readonly slots: { readonly sourceKeys: string[]; readonly preservedKeys: string[] };
};

const sha256Hex = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Remede o dinheiro do lote NO PRÓPRIO ERP — títulos, baixas, estornos e saldos da organização e do
 * lote certos, vinculados pelo mapa de correspondência da carga — por grupo e em centavos, com a
 * MESMA régua do corte financeiro: uma linha de paridade por grupo (a soma total nunca compensa a
 * diferença de um grupo) e a chave de grupo única do motor M04 (conta opaca, mês, status, moeda,
 * efeito). Recibos e demais fatos da captura são remeídos um a um pelo digest da captura, que cobre
 * os centavos de cada fato. Só leitura: funciona com o ERP congelado e não abre escrita. Forma que
 * não se sabe medir (baixa sem título do lote, centavo não inteiro, par de estorno duplicado,
 * título ilegível) devolve `undefined` → INDISPONÍVEL, nunca aprovado.
 */
async function remeasureLotMoney(
  tx: FactTx, scope: Scope, baseline: ReadonlyMap<string, M04BaselineGroup>,
): Promise<MoneyRemeasure | undefined> {
  const maps = await tx.legacyRecordMap.findMany({
    where: {
      tenant_id: scope.tenantId, import_batch_id: scope.importBatchId,
      target_model: { in: ["FinancialTitle", "FinancialEntry"] },
    },
    select: { target_model: true, target_id: true },
  });
  const titleIds = [...new Set(maps.filter(({ target_model }) => target_model === "FinancialTitle").map(({ target_id }) => target_id))];
  const mappedEntryIds = [...new Set(maps.filter(({ target_model }) => target_model === "FinancialEntry").map(({ target_id }) => target_id))];
  const entrySelect = {
    id: true, title_id: true, account_id: true, currency: true, competencia: true, amount: true, reversal_of: true,
  } as const;
  const [titles, entriesByTitle, mappedEntries] = await Promise.all([
    tx.financialTitle.findMany({
      where: { tenant_id: scope.tenantId, deleted_at: null, id: { in: titleIds } },
      select: { id: true, account_id: true, currency: true, status: true, competencia: true, amount: true, paid_amount: true },
    }) as Promise<LotTitleRow[]>,
    tx.financialEntry.findMany({
      where: { tenant_id: scope.tenantId, deleted_at: null, title_id: { in: titleIds } }, select: entrySelect,
    }) as Promise<LotEntryRow[]>,
    tx.financialEntry.findMany({
      where: { tenant_id: scope.tenantId, deleted_at: null, id: { in: mappedEntryIds } }, select: entrySelect,
    }) as Promise<LotEntryRow[]>,
  ]);
  const lotEntries = new Map<string, LotEntryRow>();
  for (const entry of [...entriesByTitle, ...mappedEntries]) lotEntries.set(entry.id, entry);
  const titleById = new Map(titles.map((title) => [title.id, title]));
  // A baixa do lote só remede com o título do lote que a sustenta: é o status do título que chaveia
  // o grupo, como na medição da carga. Sem título (ou título de fora/apagado) não se sabe medir.
  for (const entryId of mappedEntryIds) {
    const entry = lotEntries.get(entryId);
    if (!entry || entry.reversal_of !== null || !entry.title_id || !titleById.has(entry.title_id)) return undefined;
  }

  // Estornos: contrapartidas que apontam as baixas do lote. A régua da carga exclui o par ativo dos
  // efeitos (líquido zero); aqui o par é remedido entre si, em centavos, e o original sai dos grupos.
  const lotEntryIds = [...lotEntries.keys()];
  const reversals = lotEntryIds.length === 0 ? [] : await tx.financialEntry.findMany({
    where: { tenant_id: scope.tenantId, deleted_at: null, reversal_of: { in: lotEntryIds } },
    select: { id: true, reversal_of: true, amount: true },
  });
  const parity: MoneyRemeasure["parity"] = [];
  const reversedOriginals = new Set<string>();
  for (const reversal of reversals) {
    const original = lotEntries.get(reversal.reversal_of!);
    if (!original) return undefined; // não ocorre: a consulta só traz contrapartidas do lote
    const originalCents = decimalToCents(original.amount);
    const reversalCents = decimalToCents(reversal.amount as { toString(): string });
    if (!Number.isSafeInteger(originalCents) || !Number.isSafeInteger(reversalCents)) return undefined;
    if (reversedOriginals.has(original.id)) return undefined; // baixa estornada duas vezes: não se sabe medir
    reversedOriginals.add(original.id);
    parity.push({
      reportCode: `money_estorno:${sha256Hex(reversal.id)}`,
      sourceCents: String(originalCents), targetCents: String(reversalCents),
    });
  }

  const entriesOfTitle = new Map<string, LotEntryRow[]>();
  for (const entry of lotEntries.values()) {
    if (!entry.title_id) continue;
    entriesOfTitle.set(entry.title_id, [...(entriesOfTitle.get(entry.title_id) ?? []), entry]);
  }
  const groups = new Map<string, { cents: bigint; count: number }>();
  const addEffect = (group: string, cents: number): undefined => {
    const current = groups.get(group) ?? { cents: 0n, count: 0 };
    current.cents += BigInt(cents);
    current.count += 1;
    groups.set(group, current);
    return undefined;
  };
  for (const title of titles) {
    // Régua da carga: título fora da lista de status não entra nos efeitos (nem as baixas dele).
    if (!FINANCIAL_TITLE_STATUSES.some((status) => status === title.status)) continue;
    const amountCents = decimalToCents(title.amount);
    const paidCents = decimalToCents(title.paid_amount);
    if (!Number.isSafeInteger(amountCents) || !Number.isSafeInteger(paidCents)) return undefined;
    if (title.account_id) {
      addEffect(m04MoneyGroupKey(title.account_id, title.competencia, title.status, title.currency, "obligation"), amountCents);
    }
    let liveSettlementCents = 0;
    for (const entry of entriesOfTitle.get(title.id) ?? []) {
      if (entry.reversal_of !== null || reversedOriginals.has(entry.id)) continue;
      const cents = decimalToCents(entry.amount);
      if (!Number.isSafeInteger(cents)) return undefined;
      addEffect(m04MoneyGroupKey(entry.account_id, entry.competencia, title.status, entry.currency, "settlement"), cents);
      liveSettlementCents += cents;
    }
    // Saldo: o que o título declara recebido fecha com as baixas vivas dele no razão, em centavos.
    parity.push({
      reportCode: `money_saldo:${sha256Hex(title.id)}`,
      sourceCents: String(paidCents), targetCents: String(liveSettlementCents),
    });
  }

  // Uma linha por grupo (união da linha de base com a remedição), em centavos: diferença de um
  // centavo em qualquer grupo gera o próprio bloqueio, com o grupo e o valor no motivo.
  const slots = { sourceKeys: [] as string[], preservedKeys: [] as string[] };
  for (const group of new Set([...baseline.keys(), ...groups.keys()])) {
    const expected = baseline.get(group);
    const current = groups.get(group);
    const groupRef = sha256Hex(group);
    parity.push({
      reportCode: `money_grupo:${groupRef}`,
      sourceCents: (expected?.targetCents ?? 0n).toString(),
      targetCents: (current?.cents ?? 0n).toString(),
    });
    for (let index = 0; index < (expected?.targetCount ?? 0); index++) slots.sourceKeys.push(`${groupRef}:${index}`);
    for (let index = 0; index < (current?.count ?? 0); index++) slots.preservedKeys.push(`${groupRef}:${index}`);
  }
  return { parity, slots };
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
 * espera, cada fato da captura continua gravado com os mesmos centavos (o digest da captura cobre fato a fato),
 * e o dinheiro que a carga compôs continua no ERP por grupo, em centavos, na régua do corte financeiro. Nada
 * chega digitado. Sem o relatório íntegro da carga, com dimensão que não dá para reler ou com dinheiro que não
 * se sabe medir, não há medição e a volta segue pendente — nunca aprovada.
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
  if (loaded.length === 0 || loaded.some((report) => report === undefined)) return undefined;
  const countReports: LegacyReconciliationReport[] = [];
  let moneyBaseline: Map<string, M04BaselineGroup> | undefined;
  for (const rebuilt of loaded as readonly RebuiltLoadReport[]) {
    if (rebuilt.shape === "m04") {
      // Duas cargas financeiras ou dinheiro fora da régua M04: não se sabe medir → indisponível.
      if (moneyBaseline !== undefined) return undefined;
      moneyBaseline = m04MoneyBaseline(rebuilt.money);
      if (!moneyBaseline) return undefined;
      continue;
    }
    if (!hasOnlyCounts(rebuilt.report)) return undefined;
    countReports.push(rebuilt.report);
  }
  if (countReports.length === 0) return undefined;

  const expected = new Map<string, number>();
  for (const { sourceTable, sourceCount } of countReports.flatMap((report) => report.counts.tables)) {
    // A carga divide cada tabela do leilão em recortes; relidos, eles voltam a ser uma tabela só.
    const name = /^m06:([^:]+):[^:]+$/.exec(sourceTable)?.[1] ?? sourceTable;
    expected.set(name, (expected.get(name) ?? 0) + sourceCount);
  }
  const reread = await rereadCapture(tx, scope, readFacts);
  if (!reread) return undefined;
  const money = moneyBaseline ? await remeasureLotMoney(tx, scope, moneyBaseline) : undefined;
  if (moneyBaseline && !money) return undefined;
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
  // Os fatos (recibos de pagamento, notas, envios) são remeídos um a um: o digest da captura cobre os
  // centavos de cada fato, então valor trocado entre fatos — mesma soma, mesma lista — aparece aqui.
  const factSourceKeys = [...capture.factRefs];
  const factPreservedKeys = [...reread.factRefs];
  if (reread.captureDigest !== capture.captureDigest) {
    factSourceKeys.push(`valor:${capture.captureDigest}`);
    factPreservedKeys.push(`valor:${reread.captureDigest}`);
  }
  tables.push({
    sourceTable: "rollback_facts", sourceKeys: factSourceKeys, preservedKeys: factPreservedKeys, heldKeys: [], structureOnlyKeys: [],
  });
  if (money) {
    // Contagem de efeitos por grupo: um efeito a mais ou a menos no grupo é diferença de contagem.
    tables.push({
      sourceTable: "rollback_money", sourceKeys: money.slots.sourceKeys, preservedKeys: money.slots.preservedKeys,
      heldKeys: [], structureOnlyKeys: [],
    });
  }
  return {
    batchId: scope.importBatchId, tables, money: [], fiscal: [], media: [],
    parity: [
      // Uma linha por grupo de dinheiro, por par de estorno e por saldo de título — nunca uma soma total.
      ...(money?.parity ?? []),
      { reportCode: "rollback_total", sourceCents: String(capture.totalCents), targetCents: String(reread.totalCents) },
    ],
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
    // A conferência da finalização é um relatório legado; a forma M04 alimenta só a remedição.
    if (ready && ready.shape === "legacy") {
      report = ready.report;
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