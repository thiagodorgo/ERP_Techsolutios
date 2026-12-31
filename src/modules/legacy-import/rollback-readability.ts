import { LEGACY_FISCAL_DOCUMENT_TABLE } from "./importers/fiscal-documents.js";
import { LEGACY_M10_FISCAL_TABLE, LEGACY_M10_MONEY_COLUMNS } from "./importers/m10.import.js";
import { isFinancialComplementsCode } from "../reports/financial-complements.code.js";
import { LEGACY_RECONCILIATION_MONEY_FIELDS } from "./reconciliation.types.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";

/** Colunas do extrato M03 que o acervo guarda em centavos inteiros. */
const M03_CENTS_COLUMNS: Readonly<Record<string, readonly string[]>> = { conta_corrente: ["cc_saldo"], plataforma_valores: ["pv_valor"] };
/** Contas a pagar e a receber no acervo privado do M04: o valor fica como veio da origem, em reais. */
export const LEGACY_M04_BILLS_TABLE = "m04fin__contas";
/** Lista fechada: só valor que a carga guardou célula a célula pode ser relido. */
const REREADABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = { ...LEGACY_M10_MONEY_COLUMNS, ...M03_CENTS_COLUMNS, [LEGACY_M04_BILLS_TABLE]: ["ct_valor", "ct_valorpago"] };

type Report = Pick<LegacyReconciliationReport, "counts" | "money" | "fiscal" | "media" | "parity" | "geography">;
type ParityCell = { readonly table: string; readonly column: string; readonly key: string | undefined };

/** Tabelas que têm linha guardada no acervo; a que só preservou a estrutura não tem o que reler. */
const archivedTables = ({ counts }: Report): ReadonlySet<string> =>
  new Set(counts.tables.filter((table) => table.preservedCount + table.heldCount > 0).map((table) => table.sourceTable));

/** `<tabela>.<coluna>` soma a coluna; `<tabela>.<coluna>.<chave>` é uma célula. Outro código não diz onde reler. */
export function rereadableParityCell(report: Report, reportCode: string): ParityCell | undefined {
  const [, table, column, key] = /^([a-z0-9_]+)\.([a-z0-9_]+)(?:\.(.+))?$/.exec(reportCode) ?? [];
  if (!table || !column || !Object.hasOwn(REREADABLE_COLUMNS, table) || !REREADABLE_COLUMNS[table]!.includes(column)) return undefined;
  return archivedTables(report).has(table) ? { table, column, key } : undefined;
}

export type ArchiveCell = { readonly table: string; readonly column: string; readonly ref: string; readonly negative: boolean };

/** Células que formam um valor. Falta alguma, ou valor sem célula nenhuma: não há como reler. */
function rereadableCells(report: Report, refs: readonly string[] | undefined, cents: string): readonly ArchiveCell[] | undefined {
  if (!refs || (refs.length === 0 && cents !== "0")) return undefined;
  const archived = archivedTables(report);
  const cells: ArchiveCell[] = [];
  for (const reference of refs) {
    const [, sign, table, column, ref] = /^(-?)([a-z0-9_]+)\.([a-z0-9_]+):([0-9a-f]{32})$/.exec(reference) ?? [];
    if (!table || !column || !ref || !Object.hasOwn(REREADABLE_COLUMNS, table) || !REREADABLE_COLUMNS[table]!.includes(column) ||
        !archived.has(table)) return undefined;
    cells.push({ table, column, ref, negative: sign === "-" });
  }
  return cells;
}

/** Relatório complementar do M13-07: só no código com período e recorte, e com as células de onde o valor saiu. */
export function rereadableComplement(
  report: Report, { reportCode, cells, targetCents }: Report["parity"][number],
): readonly ArchiveCell[] | undefined {
  return isFinancialComplementsCode(reportCode) ? rereadableCells(report, cells, targetCents) : undefined;
}

export type M03GroupValue = { readonly groupRef: string; readonly field: string; readonly targetCents: string; readonly cells: readonly ArchiveCell[] };
/** Cada valor de cada grupo do extrato M03 com as suas células; um só sem composição deixa a parte inteira sem releitura. */
export function rereadableM03Groups(report: Report): readonly M03GroupValue[] | undefined {
  const { groups = [], composition } = report.money.m03 ?? {};
  if (!composition) return undefined;
  const byValue = new Map(composition.map(({ groupRef, field, cells }) => [`${groupRef}.${field}`, cells]));
  const values: M03GroupValue[] = [];
  for (const { groupRef, totals } of groups) {
    for (const field of LEGACY_RECONCILIATION_MONEY_FIELDS) {
      const { targetCents } = totals[field];
      const cells = rereadableCells(report, byValue.get(`${groupRef}.${field}`), targetCents);
      if (!cells) return undefined;
      values.push({ groupRef, field, targetCents, cells });
    }
  }
  return values;
}

/** O resumo gravado na carga só serve se fala das mesmas quantidades que o relatório afirma. */
const mediaCarried = ({ media, counts: { carried } }: Report) =>
  carried?.media?.references === media.references && carried.media.objects === media.objects;
const testRowsCarried = ({ money, counts: { carried } }: Report) => carried?.testRows?.count === money.excludedTestRows;

/**
 * Tudo o que o relatório da carga afirma e a volta depois de abrir não tem como reler. Uma lista só: o portão
 * financeiro a usa para não abrir sem saída, e a volta, para nunca concluir sem medir.
 */
export function unreadableAfterOpening(report: Report): readonly string[] {
  const { money, fiscal, media, parity, geography } = report;
  const archived = archivedTables(report);
  const anyArchived = (tables: readonly string[]) => tables.some((table) => archived.has(table));
  return [
    ...(geography !== undefined && !report.counts.carried?.geography ? ["geography"] : []),
    ...(media.references !== 0 && !mediaCarried(report) ? ["media"] : []),
    ...(money.m03 && !rereadableM03Groups(report) ? ["money.m03"] : []),
    ...(money.excludedTestRows !== 0 && !testRowsCarried(report) ? ["money.test_rows"] : []),
    ...(money.uniqueSettlements !== 0 && !anyArchived(Object.keys(LEGACY_M10_MONEY_COLUMNS)) ? ["money.settlements"] : []),
    ...(fiscal.groups.length !== 0 && !anyArchived([LEGACY_M10_FISCAL_TABLE, LEGACY_FISCAL_DOCUMENT_TABLE]) ? ["fiscal"] : []),
    ...parity.filter((row) => !rereadableParityCell(report, row.reportCode) && !rereadableComplement(report, row)).map(({ reportCode }) => `parity:${reportCode}`),
  ];
}

/**
 * Partes exigidas no retrato por decisão do dono ou por outro bloco. Quando o relatório da carga não guardou o que é
 * preciso para relê-las, como o relatório antigo, o portão não as recusa e a conferência avisa que a volta fica pendente.
 * Parte que não está aqui impede a abertura.
 */
const REQUIRED_IN_SNAPSHOT: Readonly<Record<string, string>> = {
  geography: "A conferência de endereços é exigida pela carga geográfica.",
  media: "A mídia segue citada mesmo quando falta, por decisão do dono.",
  "money.m03": "O extrato por grupo é exigido pela conferência do M03.",
  "money.test_rows": "As linhas de teste ficam no arquivo e fora dos totais, por decisão do dono.",
};
export const blocksOpening = (dimension: string): boolean => !Object.hasOwn(REQUIRED_IN_SNAPSHOT, dimension);

const columnList = Object.entries(REREADABLE_COLUMNS).flatMap(([table, columns]) => columns.map((column) => `${table}.${column}`)).join(", ");

/** Motivo em português, com o que é aceito, para quem monta a evidência do corte. */
export function unreadableReason(dimension: string): string {
  if (!blocksOpening(dimension)) {
    return `${REQUIRED_IN_SNAPSHOT[dimension]} Este relatório da carga não guardou o que é preciso para reler esta parte. Não impede a abertura, mas a volta depois de abrir fica pendente.`;
  }
  const accepted = dimension === "money.settlements" ? `linhas guardadas de ${Object.keys(LEGACY_M10_MONEY_COLUMNS).join(" ou ")}`
    : dimension === "fiscal" ? `linhas guardadas de ${LEGACY_M10_FISCAL_TABLE} ou ${LEGACY_FISCAL_DOCUMENT_TABLE}`
    : `<tabela>.<coluna> ou <tabela>.<coluna>.<chave>, com linhas guardadas no acervo, nestas colunas: ${columnList}; ou m13_07.<campo>.<período>.<recorte>.<linha>, com as células de onde o valor saiu`;
  return `A volta depois de abrir não consegue reler esta parte, por isso o portão não abre. Aceito: ${accepted}.`;
}
