// B-LEG-M04-08 F1 — acervo financeiro privado (namespace `m04fin__*`) e espera. Não grava dinheiro operacional.
// A linha antiga sem conta, contraparte, pátio ou data fica no acervo ÍNTEGRO e gera a pendência de código fechado
// (E-R4-1), sem perder o valor: o original inteiro segue no payload do registro privado; a razão da espera leva só
// `m04_<motivo>`, sanitizado — nunca valor pessoal, chave crua ou caminho.
import { createHash } from "node:crypto";

import { planFinancialInstitutionImport } from "../../financial-institutions/financial-institution.importer.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type {
  LegacyHistoricalRecordInput,
  LegacyHistoricalRecordMapInput,
  LegacyM04ProjectionInput,
} from "../legacy-import.types.js";
import {
  compileLegacyM04ColumnPlan,
  legacyM04MoneyToCents,
  m04HoldDraft,
  readLegacyM04Columns,
  sumLegacyM04ByTable,
  type LegacyM04InventoryRow,
} from "./m04.js";

export const M04_PRIVATE_SOURCE_TABLE_PREFIX = "m04fin__";

/** Namespace privado do acervo financeiro M04 (E-R4-4): fora do registro genérico por construção. */
export function m04PrivateSourceTable(table: string): string {
  return `${M04_PRIVATE_SOURCE_TABLE_PREFIX}${table}`;
}

/** Coluna identificadora de cada tabela na seleção F3v2 (R1.2). Chaves fora das 191 chegam como metadado do extrator. */
const M04_KEY_COLUMNS: Readonly<Record<string, string>> = {
  atendimento_seguradora: "at_valor_cliente",
  auto_socorro: "as_id",
  bancos: "bc_id",
  centro_custo: "cc_id",
  conta_corrente: "cc_nome_pessoa",
  contas: "ct_id",
  financeiras: "fn_id",
  historico: "ht_id",
  origem_conta: "oc_id",
  patio_split: "ps_nome_pessoa",
  patios: "pa_caixa",
  pessoas: "pe_id",
  veiculos: "ve_data_lancto",
  veiculos_custo: "vc_id",
};

/**
 * Coluna monetária principal de cada tabela para a soma do relatório F1 (centavos). As demais colunas monetárias
 * (`cc_pago`, `ct_valorpago`, saldos secundários etc.) ficam no acervo; a soma F1 usa a principal por tabela.
 * A reconciliação campo a campo da F4 é quem fecha os totais por conta/período/status.
 */
const M04_MONEY_COLUMNS: Readonly<Record<string, string>> = {
  atendimento_seguradora: "at_valor_cliente",
  conta_corrente: "cc_valor",
  contas: "ct_valor",
  veiculos: "ve_valor_pago",
  veiculos_custo: "vc_valor",
};

/**
 * Referências mínimas (conta, contraparte, pátio ou data) por tabela: ausência → espera `par_incompleto`
 * (ORPHAN_PARENT blocking). Decisão técnica F1: a resolução do DESTINO (procurar a conta/pessoa/pátio no ERP)
 * é da F2/F3; aqui só se detecta a falta, preservando o original. O dado antigo pode ter falta (exceção do dono).
 */
const M04_REFERENCE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  contas: ["ct_banco", "ct_cliente_forn", "ct_emissao"],
  conta_corrente: ["cc_nome_pessoa", "cc_emissao"],
  veiculos: ["ve_data_lancto"],
  veiculos_custo: ["vc_id_veic"],
  atendimento_seguradora: ["at_valor_cliente"],
  patio_split: ["ps_nome_pessoa"],
};

export type M04SourceRow = {
  /** Chave natural da linha, vinda do extrator (a coluna-ID da seleção F3v2 ou metadado tipado fora das 191). */
  readonly sourceKey: string;
  readonly row: Readonly<Record<string, unknown>>;
};

type M04FinancialInstitutionRow = {
  readonly fn_id: string | number;
  readonly fn_nome?: string | null;
};

/** Planeja o cadastro por nome e mantém uma decisão por chave antiga para o mapa ou a espera. */
export function planM04FinancialInstitutions(rows: readonly M04FinancialInstitutionRow[]) {
  const named: { sourceKey: string; name: string }[] = [];
  const missing: { sourceKey: string; motive: "par_incompleto" }[] = [];

  for (const row of rows) {
    const sourceKey = String(row.fn_id);
    const name = row.fn_nome;
    if (!name?.trim()) {
      missing.push({ sourceKey, motive: "par_incompleto" });
      continue;
    }
    named.push({ sourceKey, name });
  }

  const plan = planFinancialInstitutionImport(named);
  const create = plan.create.map(({ name, sourceKeys }) => ({ name, sourceKey: sourceKeys[0]! }));
  const ambiguous = plan.hold.flatMap(({ sourceKeys }) =>
    sourceKeys.map((sourceKey) => ({ sourceKey, motive: "conflito_de_cadastro" as const })),
  );
  return { create, hold: [...ambiguous, ...missing] };
}

export type M04HoldTarget = {
  /** Grava a espera M04 com o colapso por código (E-R4-1); `reused` = reaproveitou espera aberta de outro lote. */
  persistHold(issue: LegacyImportIssueDraft): Promise<{ readonly issueId: string; readonly reused: boolean }>;
};

export type M04ArchiveTarget = M04HoldTarget & {
  archive(record: LegacyHistoricalRecordInput): Promise<void>;
};

export type M04TableCounts = {
  readonly sourceTable: string;
  readonly sourceKeys: readonly string[];
  readonly preservedKeys: readonly string[];
  readonly heldKeys: readonly string[];
};

export type M04ArchiveCounters = {
  readonly archived: number;
  readonly held: number;
  readonly heldExisting: number;
  readonly tables: readonly M04TableCounts[];
  /** Soma por tabela em centavos (texto inteiro exato), excluídas as linhas de teste — o relatório F1. */
  readonly sums: Readonly<Record<string, string>>;
};

export type M04ArchiveInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly LegacyM04InventoryRow[];
  readonly rows: Readonly<Partial<Record<string, readonly M04SourceRow[]>>>;
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
};

type MutableTableCounts = { readonly sourceTable: string; sourceKeys: string[]; preservedKeys: string[]; heldKeys: string[] };

/** Confere o pacote do extrator antes de abrir ou reabrir o lote. */
export function assertM04Manifest(input: LegacyM04ProjectionInput): void {
  const plan = compileLegacyM04ColumnPlan(input.inventory);
  const sources = new Set(plan.map(({ table }) => table));
  for (const [field, entries] of [["manifest", input.manifest], ["row", input.rows]] as const) {
    const names = Object.keys(entries ?? {});
    if (names.length !== sources.size || names.some((name) => !sources.has(name))) {
      throw new Error(`legacy_m04_${field}_sources`);
    }
  }

  for (const table of sources) {
    const rows = input.rows[table];
    const expected = input.manifest[table];
    if (!Array.isArray(rows) || !Number.isSafeInteger(expected) || rows.length !== expected) {
      throw new Error(`legacy_m04_source_count:${table}`);
    }
    const keys = new Set<string>();
    for (const source of rows) {
      const key = source?.sourceKey;
      if (typeof key !== "string" || !Object.hasOwn(source, "sourceKey") || key.trim().length === 0) {
        throw new Error(`legacy_m04_source_key_blank:${table}`);
      }
      if (keys.has(key)) throw new Error(`legacy_m04_source_key_duplicate:${table}`);
      keys.add(key);
    }
  }
}

/** Projeta o acervo financeiro M04 no namespace privado e persiste a espera de linha sem referência mínima. */
export async function archiveLegacyM04(input: M04ArchiveInput, target: M04ArchiveTarget): Promise<M04ArchiveCounters> {
  const plan = compileLegacyM04ColumnPlan(input.inventory);
  const tablesInPlan = [...new Set(plan.map((column) => column.table))];
  const tables = new Map<string, MutableTableCounts>(tablesInPlan.map((sourceTable) => [
    sourceTable, { sourceTable, sourceKeys: [], preservedKeys: [], heldKeys: [] },
  ]));
  const sumRows: { readonly table: string; readonly amount: string | null; readonly isTest: boolean }[] = [];
  let archived = 0;
  let held = 0;
  let heldExisting = 0;

  for (const table of tablesInPlan) {
    const keyColumn = M04_KEY_COLUMNS[table];
    if (!keyColumn) throw new Error(`legacy_m04_key_column_missing:${table}`);
    const tableCounts = tables.get(table)!;
    for (const source of input.rows[table] ?? []) {
      const sourceKey = source.sourceKey;
      if (sourceKey.trim().length === 0) throw new Error(`legacy_m04_source_key_blank:${table}`);
      const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, table, sourceKey);
      const motives: string[] = [];

      const read = readLegacyM04Columns(plan, table, source.row);
      if (read.kind === "hold") {
        // Fechado: coluna fora do inventário é bug do extrator, não dado antigo.
        if (read.reason === "unknown_table" || read.reason === "unknown_column") {
          throw new Error(`legacy_m04_${read.reason}:${table}`);
        }
        motives.push(read.reason === "unexpected_structural_value" ? "campo_estrutural_preenchido" : "valor_invalido");
      }

      const record = buildPrivateRecord(input.sourceSystem, table, keyColumn, sourceKey, source.row, plan);

      if (read.kind === "ready") {
        if (m04MissingReference(plan, table, source.row)) motives.push("par_incompleto");
        const moneyColumn = M04_MONEY_COLUMNS[table];
        const moneyValue = moneyColumn ? read.values[moneyColumn] : undefined;
        if (moneyValue !== undefined && moneyValue !== null) {
          try {
            legacyM04MoneyToCents(moneyValue);
            sumRows.push({ table, amount: moneyValue, isTest: false });
          } catch {
            motives.push("valor_invalido");
          }
        }
      }

      await target.archive(record);
      archived += 1;
      tableCounts.sourceKeys.push(sourceKeyRef);
      const drafts = motives.length > 0 ? m04HoldDraft(table, sourceKeyRef, motives) : [];
      for (const draft of drafts) {
        const outcome = await target.persistHold(draft);
        if (outcome.reused) heldExisting += 1;
        else held += 1;
      }
      (drafts.length > 0 ? tableCounts.heldKeys : tableCounts.preservedKeys).push(sourceKeyRef);
    }
  }

  return {
    archived,
    held,
    heldExisting,
    tables: tablesInPlan.map((sourceTable) => {
      const counts = tables.get(sourceTable)!;
      return {
        sourceTable,
        sourceKeys: Object.freeze(counts.sourceKeys),
        preservedKeys: Object.freeze(counts.preservedKeys),
        heldKeys: Object.freeze(counts.heldKeys),
      };
    }),
    sums: sumLegacyM04ByTable(sumRows),
  };
}

function buildPrivateRecord(
  sourceSystem: string,
  table: string,
  keyColumn: string,
  sourceKey: string,
  row: Readonly<Record<string, unknown>>,
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
): LegacyHistoricalRecordInput {
  const columns = plan.filter((column) => column.table === table);
  const payload: Record<string, unknown> = {};
  const recordMaps: LegacyHistoricalRecordMapInput[] = [];
  for (const column of columns) {
    const value = row[column.column] ?? null;
    if (column.destination === "structure_only") continue; // campos estruturais vazios nunca entram no payload
    payload[column.column] = value;
    if (column.destination === "record_map" && typeof value === "string" && value.length > 0) {
      recordMaps.push({
        sourceTable: column.itemId,
        sourceKey: value,
        relationType: column.column === keyColumn ? "1:1" : "1:N",
      });
    }
  }
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([left], [right]) => left.localeCompare(right))));
  return {
    sourceSystem,
    sourceTable: m04PrivateSourceTable(table),
    sourceKey,
    recordClass: "historical",
    periodState: "historical",
    branchId: null,
    businessDate: null,
    payload,
    payloadSchemaVersion: `m04_fin_${table}@1`,
    integritySha256: createHash("sha256").update(canonical, "utf8").digest("hex"),
    attachments: [],
    recordMaps,
  };
}

/** Verdadeiro quando a linha não traz uma das referências mínimas da tabela (conta, contraparte, pátio ou data). */
function m04MissingReference(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
  table: string,
  row: Readonly<Record<string, unknown>>,
): boolean {
  const refs = M04_REFERENCE_COLUMNS[table];
  if (!refs || refs.length === 0) return false;
  const known = new Set(plan.filter((column) => column.table === table && column.destination !== "structure_only").map((column) => column.column));
  return refs.some((column) => {
    if (!known.has(column)) return false; // referência fora da seleção F3v2: não é "falta" — chega como metadado (F2)
    const value = row[column];
    return value === null || value === undefined || typeof value !== "string" || value.trim() === "";
  });
}