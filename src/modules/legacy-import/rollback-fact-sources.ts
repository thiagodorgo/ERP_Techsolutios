import { createHash } from "node:crypto";

import type { LegacyReconciliationResult, Prisma } from "@prisma/client";

import { FINANCIAL_TITLE_STATUSES } from "../financial-titles/financial-title.types.js";
import {
  LEGACY_FISCAL_DOCUMENT_TABLE, LEGACY_FISCAL_SERIES, LEGACY_FISCAL_STATUS_UNMAPPED, legacyFiscalTypeCode, mapLegacyFiscalStatus,
} from "./importers/fiscal-documents.js";
import {
  isLegacyM10RowIntact, LEGACY_M10_FISCAL_TABLE, LEGACY_M10_MONEY_COLUMNS, legacyM10CellCents, remeasureLegacyM10,
} from "./importers/m10.import.js";
import { legacyM04MoneyToCents } from "./importers/m04.js";
import { legacyIssueKeyRef } from "./legacy-import-issues.service.js";
import { legacyCellRef, legacyReconciliationIntegrity, m04MoneyGroupKey, reconcileLegacySnapshot } from "./reconciliation.engine.js";
import { getLegacyReconciliationDimensions, readMeasuredVersion } from "./reconciliation.repository.js";
import { LEGACY_RECONCILIATION_M04_VERSION, LEGACY_RECONCILIATION_MONEY_FIELDS } from "./reconciliation.types.js";
import type { LegacyCarriedParts, LegacyReconciliationReport, LegacyReconciliationSnapshot } from "./reconciliation.types.js";
import {
  planAfterOpenCapture,
  type AfterOpenFact,
  type AfterOpenReconciliation,
  type RollbackCapture,
} from "./rollback.service.js";
import type { ResolveAfterOpenRollbackSources } from "./rollback-prisma.repository.js";
import { readCarriedParts } from "./carried-parts.js";
import {
  LEGACY_M04_BILLS_TABLE, rereadableComplement, rereadableM03Groups, rereadableParityCell, unreadableAfterOpening, type ArchiveCell,
} from "./rollback-readability.js";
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
  return state?.t0 ? { ...planAfterOpenCapture(scope, state.t0, await readFacts(state.t0)), t0: state.t0 } : undefined;
}

/** Avisa qual dimensão da carga não tem como ser relida. Sempre devolve "sem medição": nunca aprova. */
type Unavailable = (dimension: string) => undefined;
type ArchivedRow = { readonly source_key: string; readonly record_class: string; readonly payload: unknown; readonly integrity_sha256: string | null };
type ArchiveReader = (sourceTable: string) => Promise<readonly ArchivedRow[]>;
type LegacyRemeasure = Pick<LegacyReconciliationSnapshot, "tables" | "parity">;

const ARCHIVE_PAGE = 5000;
/** As linhas de uma tabela da origem guardadas no acervo deste lote e desta organização, lidas uma vez só. */
function archiveReader(tx: FactTx, { tenantId, importBatchId }: Scope): ArchiveReader {
  const tables = new Map<string, Promise<readonly ArchivedRow[]>>();
  const read = async (sourceTable: string) => {
    const rows: ArchivedRow[] = [];
    for (let after: string | undefined; ;) {
      const page = await tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, import_batch_id: importBatchId, source_table: sourceTable, ...(after ? { id: { gt: after } } : {}) },
        select: { id: true, source_key: true, record_class: true, payload: true, integrity_sha256: true },
        orderBy: { id: "asc" }, take: ARCHIVE_PAGE,
      });
      // Linha guardada sem conteúdo não tem o que reler.
      if (page.some(({ payload }) => !payload || typeof payload !== "object")) throw new Error("legacy_archived_payload_invalid");
      rows.push(...page);
      if (page.length < ARCHIVE_PAGE) return rows;
      after = page.at(-1)!.id;
    }
  };
  return (sourceTable) => {
    const rows = tables.get(sourceTable) ?? read(sourceTable);
    tables.set(sourceTable, rows);
    return rows;
  };
}

/** Linha de teste fica no arquivo e fora de todo valor, inclusive na releitura. */
const isTestRow = ({ record_class }: ArchivedRow) => record_class === "test";

function archivedCents(table: string, column: string, { payload }: ArchivedRow): bigint {
  if (Object.hasOwn(LEGACY_M10_MONEY_COLUMNS, table)) return BigInt(legacyM10CellCents(column, payload));
  const cents = (payload as Record<string, unknown>)[column];
  if (cents === null || cents === undefined) return 0n;
  if (table === LEGACY_M04_BILLS_TABLE && typeof cents === "string") return legacyM04MoneyToCents(cents) ?? 0n;
  if (typeof cents !== "string" || !/^-?\d+$/.test(cents)) throw new Error("legacy_archived_cents_invalid");
  return BigInt(cents);
}

/** Um lugar por unidade contada: quantidade diferente dos dois lados vira diferença de contagem. */
const slots = (name: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${name}:${index}`);
const comparedTable = (sourceTable: string, sourceKeys: string[], preservedKeys: string[]) =>
  ({ sourceTable, sourceKeys, preservedKeys, heldKeys: [], structureOnlyKeys: [] });

/**
 * Relê no acervo o dinheiro que o relatório da carga afirma: refaz as linhas pelas contas do próprio importador e
 * compara os seis totais em centavos, os grupos e a quantidade de assentamentos. O relatório não guarda os centavos
 * de cada grupo; quem os protege é o selo gravado em cada linha, que acusa até a troca de um centavo entre grupos.
 */
async function remeasureLegacyMoney(
  { batchId, money: loaded }: LegacyReconciliationReport, moneyTables: readonly string[], archive: ArchiveReader,
): Promise<LegacyRemeasure> {
  const seals = { expected: [] as string[], intact: [] as string[] };
  const money: LegacyReconciliationSnapshot["money"] = [];
  for (const table of moneyTables) {
    const rows = await archive(table);
    for (const row of rows) {
      const seal = `selo:${table}:${row.source_key}`;
      seals.expected.push(seal);
      if (isLegacyM10RowIntact(row)) seals.intact.push(seal);
    }
    money.push(...remeasureLegacyM10(table, rows).money.map((row, index) => isTestRow(rows[index]!) ? { ...row, recordClass: "test" } : row));
  }
  const { money: reread } = reconcileLegacySnapshot({ batchId, tables: [], money, fiscal: [], media: [], parity: [] });
  const groupKeys = (groups: typeof loaded.groups) =>
    groups.map(({ processRef, accountRef, month, beneficiaryRef }) => sha256Hex(JSON.stringify([processRef, accountRef, month, beneficiaryRef])));
  const settlements = ({ uniqueSettlements, duplicateSettlementsIgnored, excludedTestRows }: typeof loaded) =>
    [...slots("unico", uniqueSettlements), ...slots("repetido", duplicateSettlementsIgnored), ...slots("teste", excludedTestRows)];
  return {
    tables: [
      comparedTable("legacy_money_groups", groupKeys(loaded.groups), groupKeys(reread.groups)),
      comparedTable("legacy_money_rows", [...settlements(loaded), ...seals.expected], [...settlements(reread), ...seals.intact]),
    ],
    parity: LEGACY_RECONCILIATION_MONEY_FIELDS.map((field) => ({
      reportCode: `legacy_money.${field}`,
      sourceCents: loaded.totals[field].targetCents, targetCents: reread.totals[field].targetCents,
    })),
  };
}

/** Refaz a contagem das notas por tipo, série e situação, com os mesmos mapas da carga. */
async function remeasureLegacyFiscal(
  { fiscal: loaded }: LegacyReconciliationReport, fiscalTables: readonly string[], archive: ArchiveReader,
): Promise<LegacyRemeasure> {
  const group = (type: string, series: string, status: string) => sha256Hex(JSON.stringify([type, series, status]));
  const counts = new Map<string, number>();
  for (const table of fiscalTables) {
    const rows = await archive(table);
    const documents = table === LEGACY_M10_FISCAL_TABLE ? remeasureLegacyM10(table, rows).fiscal : rows.map(({ payload }) => {
      const { df_tipo, df_status } = payload as { readonly df_tipo?: unknown; readonly df_status?: unknown };
      return { type: legacyFiscalTypeCode(df_tipo), series: LEGACY_FISCAL_SERIES, status: mapLegacyFiscalStatus(df_status) ?? LEGACY_FISCAL_STATUS_UNMAPPED };
    });
    for (const { type, series, status } of documents) {
      const key = group(type, series, status);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return {
    tables: [comparedTable("legacy_fiscal",
      loaded.groups.flatMap(({ type, series, status, targetCount }) => slots(group(type, series, status), targetCount)),
      [...counts].flatMap(([key, count]) => slots(key, count)))],
    parity: [],
  };
}

type CarriedReader = (parts: readonly (keyof LegacyCarriedParts)[]) => Promise<LegacyCarriedParts>;

/** Compara o resumo gravado na carga com o que o banco mostra agora: cada quantidade e o conteúdo. */
async function remeasureCarriedParts(carried: LegacyCarriedParts, readCarried: CarriedReader): Promise<LegacyRemeasure> {
  const facts = (parts: LegacyCarriedParts) => Object.entries(parts).flatMap(([part, summary]) =>
    Object.entries(summary).map(([name, value]) => `${part}.${name}:${value}`));
  const reread = await readCarried(Object.keys(carried) as (keyof LegacyCarriedParts)[]);
  return { tables: [comparedTable("legacy_carried", facts(carried), facts(reread))], parity: [] };
}

/** Soma as células do acervo que formam um valor. Célula que sumiu vira falta, não zero. */
async function sumArchiveCells(cells: readonly ArchiveCell[], archive: ArchiveReader, index: Map<string, Map<string, ArchivedRow>>) {
  let cents = 0n;
  let missing = 0;
  for (const { table, column, ref, negative } of cells) {
    let rows = index.get(table);
    if (!rows) {
      const cellKey = (sourceKey: string) => legacyCellRef({ sourceTable: table, sourceColumn: column, sourceKey }).split(":")[1]!;
      rows = new Map((await archive(table)).filter((row) => !isTestRow(row)).map((row) => [cellKey(row.source_key), row]));
      index.set(table, rows);
    }
    const row = rows.get(ref);
    if (!row) { missing++; continue; }
    const value = archivedCents(table, column, row);
    cents += negative ? -value : value;
  }
  return { cents: cents.toString(), missing };
}

/** Relê, em centavos, cada valor que o relatório compôs com células do acervo: grupos do M03 e complementos do M13-07. */
async function remeasureComposedValues(report: LegacyReconciliationReport, archive: ArchiveReader): Promise<LegacyRemeasure> {
  const values = [
    ...(rereadableM03Groups(report) ?? []).map(({ groupRef, field, targetCents, cells }) => ({ reportCode: `m03_grupo:${groupRef}.${field}`, targetCents, cells })),
    ...report.parity.flatMap((row) => {
      const cells = rereadableComplement(report, row);
      return cells ? [{ reportCode: row.reportCode, targetCents: row.targetCents, cells }] : [];
    }),
  ];
  if (values.length === 0) return { tables: [], parity: [] };
  const index = new Map<string, Map<string, ArchivedRow>>();
  const found: string[] = [];
  const parity: LegacyRemeasure["parity"] = [];
  for (const { reportCode, targetCents, cells } of values) {
    const { cents, missing } = await sumArchiveCells(cells, archive, index);
    if (missing === 0) found.push(reportCode);
    parity.push({ reportCode, sourceCents: targetCents, targetCents: cents });
  }
  return { tables: [comparedTable("legacy_composed", values.map(({ reportCode }) => reportCode), found)], parity };
}

/**
 * Relê cada dimensão que o relatório legado da carga afirma. Nada é aceito por estar presente nem copiado dele: o
 * lado do ERP vem sempre do acervo. Dimensão sem chave para ser relida devolve "sem medição", com o nome dela, pela
 * mesma lista que o portão financeiro consulta antes de abrir.
 */
async function remeasureLegacyReport(
  report: LegacyReconciliationReport, archive: ArchiveReader, readCarried: CarriedReader, unavailable: Unavailable,
): Promise<LegacyRemeasure | undefined> {
  const { money, fiscal, parity, counts } = report;
  const [unreadable] = unreadableAfterOpening(report);
  if (unreadable) return unavailable(unreadable);
  const loadedTables = new Set(counts.tables.map(({ sourceTable }) => sourceTable));
  const moneyTables = Object.keys(LEGACY_M10_MONEY_COLUMNS).filter((table) => loadedTables.has(table));
  const fiscalTables = [LEGACY_M10_FISCAL_TABLE, LEGACY_FISCAL_DOCUMENT_TABLE].filter((table) => loadedTables.has(table));
  const cells = parity.flatMap((row) => {
    const cell = rereadableParityCell(report, row.reportCode);
    return cell ? [{ ...row, cell }] : [];
  });

  const result: LegacyRemeasure = { tables: [], parity: [] };
  const include = ({ tables, parity: rows }: LegacyRemeasure) => { result.tables.push(...tables); result.parity.push(...rows); };
  try {
    if (counts.carried) include(await remeasureCarriedParts(counts.carried, readCarried));
    include(await remeasureComposedValues(report, archive));
    if (money.uniqueSettlements !== 0) include(await remeasureLegacyMoney(report, moneyTables, archive));
    if (fiscal.groups.length !== 0) include(await remeasureLegacyFiscal(report, fiscalTables, archive));
    const found: string[] = [];
    for (const { reportCode, targetCents, cell } of cells) {
      const { table, column, key } = cell;
      const rows = (await archive(table)).filter((row) => !isTestRow(row) && (key === undefined || row.source_key === key));
      if (rows.length) found.push(reportCode);
      const cents = rows.reduce((total, row) => total + archivedCents(table, column, row), 0n);
      result.parity.push({ reportCode, sourceCents: targetCents, targetCents: cents.toString() });
    }
    if (cells.length) include({ tables: [comparedTable("legacy_parity", cells.map(({ reportCode }) => reportCode), found)], parity: [] });
  } catch (error) {
    // Linha do acervo que as contas da carga não leem mais não é medida; falha de banco sobe como erro.
    if (error instanceof Error && /^(legacy_|conflicting_duplicate_settlement|invalid_reconciliation_input)/.test(error.message)) {
      return unavailable("archive.unreadable");
    }
    throw error;
  }
  return result;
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
  readonly abatement_amount: { toString(): string };
};
type LotEntryRow = {
  readonly id: string; readonly title_id: string | null; readonly account_id: string; readonly currency: string;
  readonly competencia: string; readonly amount: { toString(): string }; readonly reversal_of: string | null;
  readonly created_at: Date;
};
type MoneyRemeasure = {
  readonly parity: { reportCode: string; sourceCents: string; targetCents: string }[];
  readonly slots: { readonly sourceKeys: string[]; readonly preservedKeys: string[] };
};

const sha256Hex = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/** A situação do título na abertura, refeita pelas baixas que já existiam. Quem não mexeu no título depois não a muda. */
function statusAtOpening(amountCents: number, abatementCents: number, settledCents: number): string {
  if (settledCents === 0) return "open";
  return settledCents + abatementCents >= amountCents ? "paid" : "partially_paid";
}

/**
 * Centavos de abatimento que mudaram a partir da abertura, por título: soma o que foi dado depois e tira o que foi
 * desfeito depois. O título guarda só o abatimento de agora; menos esta mudança, ele volta ao que valia na abertura.
 */
async function readAbatementChanges(
  tx: FactTx, { tenantId }: Scope, titleIds: readonly string[], opening: number,
): Promise<ReadonlyMap<string, number> | undefined> {
  const changes = new Map<string, number>();
  if (titleIds.length === 0) return changes;
  const rows = await tx.financialTitleAbatement.findMany({
    where: { tenant_id: tenantId, title_id: { in: [...titleIds] } },
    select: { id: true, title_id: true, amount: true, reverses_abatement_id: true, created_at: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of rows) {
    if (row.created_at.getTime() < opening) continue;
    // A reversão vale os centavos do abatimento que ela desfaz.
    const given = row.reverses_abatement_id === null ? row : byId.get(row.reverses_abatement_id);
    const cents = given && decimalToCents(given.amount);
    if (cents === undefined || !Number.isSafeInteger(cents)) return undefined;
    changes.set(row.title_id, (changes.get(row.title_id) ?? 0) + (given === row ? cents : -cents));
  }
  return changes;
}

/**
 * Remede o dinheiro do lote NO PRÓPRIO ERP — títulos, baixas, estornos e saldos da organização e do
 * lote certos, vinculados pelo mapa de correspondência da carga — por grupo e em centavos, com a
 * MESMA régua do corte financeiro: uma linha de paridade por grupo (a soma total nunca compensa a
 * diferença de um grupo) e a chave de grupo única do motor M04 (conta opaca, mês, status, moeda,
 * efeito). Recibos e demais fatos da captura são remeídos um a um pelo digest da captura, que cobre
 * os centavos de cada fato. Só leitura: funciona com o ERP congelado e não abre escrita. Forma que
 * não se sabe medir (baixa sem título do lote, centavo não inteiro, par de estorno duplicado,
 * título ilegível) devolve `undefined` → INDISPONÍVEL, nunca aprovado. Baixa ou estorno gravado a partir
 * da abertura (T0) é operação: não entra na linha de base da carga e segue na captura e no saldo do título.
 */
async function remeasureLotMoney(
  tx: FactTx, scope: Scope, baseline: ReadonlyMap<string, M04BaselineGroup>, t0: string,
): Promise<MoneyRemeasure | undefined> {
  const opening = Date.parse(t0);
  const isOperation = (row: { readonly created_at?: Date }) => (row.created_at?.getTime() ?? 0) >= opening;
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
    id: true, title_id: true, account_id: true, currency: true, competencia: true, amount: true, reversal_of: true, created_at: true,
  } as const;
  const [titles, entriesByTitle, mappedEntries] = await Promise.all([
    tx.financialTitle.findMany({
      where: { tenant_id: scope.tenantId, deleted_at: null, id: { in: titleIds } },
      select: { id: true, account_id: true, currency: true, status: true, competencia: true, amount: true, paid_amount: true, abatement_amount: true },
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
    select: { id: true, reversal_of: true, amount: true, created_at: true },
  });
  const abatementChanges = await readAbatementChanges(tx, scope, titles.map(({ id }) => id), opening);
  if (!abatementChanges) return undefined;
  const parity: MoneyRemeasure["parity"] = [];
  const reversedOriginals = new Set<string>();
  const reversedAfterOpening = new Set<string>();
  for (const reversal of reversals) {
    const original = lotEntries.get(reversal.reversal_of!);
    if (!original) return undefined; // não ocorre: a consulta só traz contrapartidas do lote
    const originalCents = decimalToCents(original.amount);
    const reversalCents = decimalToCents(reversal.amount as { toString(): string });
    if (!Number.isSafeInteger(originalCents) || !Number.isSafeInteger(reversalCents)) return undefined;
    if (reversedOriginals.has(original.id)) return undefined; // baixa estornada duas vezes: não se sabe medir
    reversedOriginals.add(original.id);
    if (isOperation(reversal)) reversedAfterOpening.add(original.id);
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
    const abatementCents = decimalToCents(title.abatement_amount);
    if (![amountCents, paidCents, abatementCents].every(Number.isSafeInteger)) return undefined;
    let liveSettlementCents = 0;
    let settledAtOpening = 0;
    let touchedAfterOpening = false;
    const loadedEntries: { readonly entry: LotEntryRow; readonly cents: number }[] = [];
    for (const entry of entriesOfTitle.get(title.id) ?? []) {
      if (entry.reversal_of !== null) continue;
      const cents = decimalToCents(entry.amount);
      if (!Number.isSafeInteger(cents)) return undefined;
      const reversedLater = reversedAfterOpening.has(entry.id);
      if (!reversedOriginals.has(entry.id)) liveSettlementCents += cents;
      if (isOperation(entry) || reversedLater) touchedAfterOpening = true;
      if (isOperation(entry) || (reversedOriginals.has(entry.id) && !reversedLater)) continue;
      loadedEntries.push({ entry, cents });
      settledAtOpening += cents;
    }
    const abatementAtOpening = abatementCents - (abatementChanges.get(title.id) ?? 0);
    const status = touchedAfterOpening ? statusAtOpening(amountCents, abatementAtOpening, settledAtOpening) : title.status;
    if (title.account_id) {
      addEffect(m04MoneyGroupKey(title.account_id, title.competencia, status, title.currency, "obligation"), amountCents);
    }
    for (const { entry, cents } of loadedEntries) {
      addEffect(m04MoneyGroupKey(entry.account_id, entry.competencia, status, entry.currency, "settlement"), cents);
    }
    // Saldo: o que o título declara recebido fecha com as baixas vivas dele no razão, em centavos.
    // O abatimento não passa pelo caixa: não está em `paid_amount` nem nas baixas, e fica fora dos dois lados.
    parity.push({
      reportCode: `money_saldo:${sha256Hex(title.id)}`,
      sourceCents: String(paidCents), targetCents: String(liveSettlementCents),
    });
  }

  // Uma linha por grupo (união da linha de base com a remedição), em centavos: diferença de um
  // centavo em qualquer grupo gera o próprio bloqueio, com o grupo e o valor no motivo.
  const moneySlots = { sourceKeys: [] as string[], preservedKeys: [] as string[] };
  for (const group of new Set([...baseline.keys(), ...groups.keys()])) {
    const expected = baseline.get(group);
    const current = groups.get(group);
    const groupRef = sha256Hex(group);
    parity.push({
      reportCode: `money_grupo:${groupRef}`,
      sourceCents: (expected?.targetCents ?? 0n).toString(),
      targetCents: (current?.cents ?? 0n).toString(),
    });
    for (let index = 0; index < (expected?.targetCount ?? 0); index++) moneySlots.sourceKeys.push(`${groupRef}:${index}`);
    for (let index = 0; index < (current?.count ?? 0); index++) moneySlots.preservedKeys.push(`${groupRef}:${index}`);
  }
  return { parity, slots: moneySlots };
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
  report: (dimension: string) => void = () => {},
): Promise<LegacyReconciliationSnapshot | undefined> {
  const unavailable: Unavailable = (dimension) => { report(dimension); return undefined; };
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
  if (loaded.length === 0 || loaded.some((rebuilt) => rebuilt === undefined)) return unavailable("load_report");
  const countReports: LegacyReconciliationReport[] = [];
  let moneyBaseline: Map<string, M04BaselineGroup> | undefined;
  for (const rebuilt of loaded as readonly RebuiltLoadReport[]) {
    if (rebuilt.shape === "m04") {
      // Duas cargas financeiras ou dinheiro fora da régua M04: não se sabe medir → indisponível.
      if (moneyBaseline !== undefined) return unavailable("m04.money");
      moneyBaseline = m04MoneyBaseline(rebuilt.money);
      if (!moneyBaseline) return unavailable("m04.money");
      continue;
    }
    countReports.push(rebuilt.report);
  }
  if (countReports.length === 0) return unavailable("counts");

  const expected = new Map<string, number>();
  for (const { sourceTable, preservedCount, heldCount } of countReports.flatMap(({ counts }) => counts.tables)) {
    // Linha só de estrutura não é gravada pela carga: não há o que reler, e aparecer uma é diferença.
    // A carga divide cada tabela do leilão em recortes; relidos, eles voltam a ser uma tabela só.
    const name = /^m06:([^:]+):[^:]+$/.exec(sourceTable)?.[1] ?? sourceTable;
    expected.set(name, (expected.get(name) ?? 0) + preservedCount + heldCount);
  }
  const reread = await rereadCapture(tx, scope, readFacts);
  if (!reread) return unavailable("capture");
  const money = moneyBaseline ? await remeasureLotMoney(tx, scope, moneyBaseline, reread.t0) : undefined;
  if (moneyBaseline && !money) return unavailable("m04.money");
  const archive = archiveReader(tx, scope);
  const readCarried: CarriedReader = (parts) => readCarriedParts(tx, scope, parts, new Date(reread.t0));
  const legacy: LegacyRemeasure = { tables: [], parity: [] };
  for (const loadedReport of countReports) {
    const remeasured = await remeasureLegacyReport(loadedReport, archive, readCarried, unavailable);
    if (!remeasured) return undefined;
    // Dois relatórios que afirmam o mesmo dinheiro não têm como ser separados na releitura.
    if (legacy.tables.length && remeasured.tables.length) return unavailable("money.settlements");
    legacy.tables.push(...remeasured.tables);
    legacy.parity.push(...remeasured.parity);
  }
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
  tables.push(...legacy.tables);
  return {
    batchId: scope.importBatchId, tables, money: [], fiscal: [], media: [],
    parity: [
      // Uma linha por grupo de dinheiro, por par de estorno e por saldo de título — nunca uma soma total.
      ...(money?.parity ?? []),
      ...legacy.parity,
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
      measureReconciliation: (capture, unavailable) => measureRealReconciliation(tx, scope, capture, readFacts, unavailable),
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