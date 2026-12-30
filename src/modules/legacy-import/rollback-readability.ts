import { LEGACY_FISCAL_DOCUMENT_TABLE } from "./importers/fiscal-documents.js";
import { LEGACY_M10_FISCAL_TABLE, LEGACY_M10_MONEY_COLUMNS } from "./importers/m10.import.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";

/** Colunas do extrato M03 que o acervo guarda em centavos inteiros. */
const M03_CENTS_COLUMNS: Readonly<Record<string, readonly string[]>> = { conta_corrente: ["cc_saldo"], plataforma_valores: ["pv_valor"] };
/** Lista fechada: só valor que a carga guardou célula a célula pode ser relido. */
const REREADABLE_COLUMNS = { ...LEGACY_M10_MONEY_COLUMNS, ...M03_CENTS_COLUMNS };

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

/**
 * Tudo o que o relatório da carga afirma e a volta depois de abrir não tem como reler. Uma lista só: o portão
 * financeiro a usa para não abrir sem saída, e a volta, para nunca concluir sem medir.
 */
export function unreadableAfterOpening(report: Report): readonly string[] {
  const { money, fiscal, media, parity, geography } = report;
  const archived = archivedTables(report);
  const anyArchived = (tables: readonly string[]) => tables.some((table) => archived.has(table));
  return [
    ...(geography !== undefined ? ["geography"] : []),
    ...(media.references !== 0 ? ["media"] : []),
    ...(money.m03 ? ["money.m03"] : []),
    ...(money.excludedTestRows !== 0 ? ["money.test_rows"] : []),
    ...(money.uniqueSettlements !== 0 && !anyArchived(Object.keys(LEGACY_M10_MONEY_COLUMNS)) ? ["money.settlements"] : []),
    ...(fiscal.groups.length !== 0 && !anyArchived([LEGACY_M10_FISCAL_TABLE, LEGACY_FISCAL_DOCUMENT_TABLE]) ? ["fiscal"] : []),
    ...parity.filter(({ reportCode }) => !rereadableParityCell(report, reportCode)).map(({ reportCode }) => `parity:${reportCode}`),
  ];
}

/**
 * Partes exigidas no retrato por decisão do dono ou por outro bloco: o portão não as recusa, e a conferência avisa
 * que a volta depois de abrir fica pendente nelas. Parte que não está aqui impede a abertura.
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
    return `${REQUIRED_IN_SNAPSHOT[dimension]} Não impede a abertura, mas a volta depois de abrir não relê esta parte e fica pendente.`;
  }
  const accepted = dimension === "money.settlements" ? `linhas guardadas de ${Object.keys(LEGACY_M10_MONEY_COLUMNS).join(" ou ")}`
    : dimension === "fiscal" ? `linhas guardadas de ${LEGACY_M10_FISCAL_TABLE} ou ${LEGACY_FISCAL_DOCUMENT_TABLE}`
    : `<tabela>.<coluna> ou <tabela>.<coluna>.<chave>, com linhas guardadas no acervo, nestas colunas: ${columnList}`;
  return `A volta depois de abrir não consegue reler esta parte, por isso o portão não abre. Aceito: ${accepted}.`;
}
