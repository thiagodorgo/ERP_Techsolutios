// B-LEG-M05-05 F1 — acervo e espera. A projeção não escreve dinheiro vivo.
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import { LEGACY_IMPORT_ISSUE_CODES, type LegacyImportIssueDraft, type LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import type { LegacyColumnInventoryRow } from "../legacy-column-plan.js";
import type { LegacyReconciliationSnapshot } from "../reconciliation.types.js";
import type { YardPayoutProfile } from "../../payouts/payout.types.js";
import { compileLegacyM05ColumnPlan, LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES, legacyM05Percent, type LegacyM05Table } from "./m05.js";

export type M05ArchiveInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly LegacyColumnInventoryRow[];
  readonly rows: Readonly<Partial<Record<LegacyM05Table, readonly LegacySourceRow[]>>>;
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
  /** Chaves de pátio com pagamento on-line anterior, apuradas fora desta projeção. */
  readonly paidYardSourceKeys?: readonly string[];
};

export type M05ArchiveTarget = {
  archive(record: LegacyHistoricalRecordInput): Promise<void>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
  hasMap(sourceTable: string, sourceKey: string): Promise<boolean>;
  /** Resolve a chave legada do pátio no UUID do Yard mapeado (target_model = 'Yard'), ou null. */
  resolveYardId(sourceKey: string): Promise<string | null>;
  /** Perfil ACTIVE do pátio, ou null quando não há perfil vigente. */
  findActiveYardPayoutProfile(yardId: string): Promise<YardPayoutProfile | null>;
};

export type M05PayoutDecision =
  | { readonly kind: "draft"; readonly sourceKey: string; readonly yardId: string; readonly profileId: string }
  | { readonly kind: "card_machine"; readonly sourceKey: string };

export type M05ArchiveCounters = {
  readonly archived: number;
  readonly held: number;
  readonly tables: LegacyReconciliationSnapshot["tables"];
  readonly payoutDecisions: readonly M05PayoutDecision[];
};

export async function archiveLegacyM05(input: M05ArchiveInput, target: M05ArchiveTarget): Promise<M05ArchiveCounters> {
  const columns = compileLegacyM05ColumnPlan(input.inventory);
  const paidYards = new Set(input.paidYardSourceKeys ?? []);
  const splitSums = new Map<string, bigint>();
  const payoutDecisions: M05PayoutDecision[] = [];
  const tables: LegacyReconciliationSnapshot["tables"] = [
    ...LEGACY_M05_TABLES, "perc_rateio_contas", "rateio_contas",
  ].map((sourceTable) => ({ sourceTable, sourceKeys: [], preservedKeys: [], heldKeys: [], structureOnlyKeys: [] }));
  let archived = 0;
  let held = 0;
  for (const table of LEGACY_M05_TABLES) {
    for (const row of input.rows[table] ?? []) {
      const transformed = transformLegacyRow({
        sourceSystem: input.sourceSystem, table, keyColumns: [LEGACY_M05_KEY_COLUMNS[table]],
        columns: columns.filter((column) => column.table === table),
      }, row);
      const sourceKey = transformed.record.sourceKey;
      const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, table, sourceKey);
      const issues: LegacyImportIssueDraft[] = [];
      const rawCompany = row[companyColumn(table)];
      let branchId: string | null = null;
      if (rawCompany !== null && rawCompany !== undefined && String(rawCompany).trim()) {
        const company = String(rawCompany).trim();
        branchId = input.sourceOrganizationMap?.[company] ?? null;
        if (!branchId) throw new Error("legacy_import_decision_required:D-M14-05:unmapped_empresa");
      }
      const isTest = (table === "patio_split" && isTestName(row.ps_nome_pessoa))
        || (table === "pessoas" && (isTestName(row.pe_razao) || isTestName(row.pe_fantasia)));
      const record: LegacyHistoricalRecordInput = {
        ...transformed.record,
        branchId,
        recordClass: isTest ? "test" : transformed.record.recordClass,
        recordMaps: [{ sourceTable: table, sourceKey, relationType: "1:1" }, ...transformed.record.recordMaps],
      };
      if (isTest) issues.push(draft(table, sourceKeyRef, "M05_E02", "blocking", "Linha de teste aguarda decisão D10."));
      if (table === "patios") {
        const rate = legacyM05Percent(row.pa_perc);
        const oldSubaccount = nonZero(row.pa_s2p_id);
        if ((rate.kind === "zero" || rate.kind === "empty") && oldSubaccount && paidYards.has(sourceKey)) {
          issues.push(draft(table, sourceKeyRef, "M05_E01", "blocking", "Percentual antigo zero ou vazio com pagamento exige conferência."));
        }
        if (rate.kind === "invalid") issues.push(draft(table, sourceKeyRef, "M05_E06", "blocking", "Percentual antigo inválido exige conferência."));
        if (!await target.hasMap("patios", sourceKey)) {
          issues.push(draft(table, sourceKeyRef, "M05_E04", "review", "Correspondência de pátio ausente."));
        }
        const yardId = await target.resolveYardId(sourceKey);
        const payoutProfile = yardId ? await target.findActiveYardPayoutProfile(yardId) : null;
        if (payoutProfile?.receiptMode === "PLATFORM_ACCOUNT") {
          payoutDecisions.push({ kind: "draft", sourceKey, yardId: yardId as string, profileId: payoutProfile.id });
        } else if (payoutProfile?.receiptMode === "CARD_MACHINE_MANUAL") {
          payoutDecisions.push({ kind: "card_machine", sourceKey });
        } else {
          issues.push(draft(table, sourceKeyRef, "M05_E07", "blocking", "Falta definir recebedor: regra de repasse do pátio não cadastrada."));
        }
      } else if (table === "pessoas") {
        if (legacyM05Percent(row.pe_percentual).kind === "valid") {
          issues.push(draft(table, sourceKeyRef, "M05_E05", "review", "Percentual de pessoa é apenas histórico."));
        }
        if (!await target.hasMap("pessoas", sourceKey)) {
          issues.push(draft(table, sourceKeyRef, "M05_E04", "review", "Correspondência de pessoa ausente."));
        }
      } else {
        const yardKey = nonZero(table === "patio_split" ? row.ps_patio : row.ips_patio);
        if (yardKey && !await target.hasMap("patios", yardKey)) {
          issues.push(draft(table, sourceKeyRef, "M05_E04", "review", "Correspondência de pátio ausente."));
        }
        const personKey = nonZero(table === "patio_split" ? row.ps_id_pessoa : row.ips_id_pessoa);
        if (personKey && !await target.hasMap("pessoas", personKey)) {
          issues.push(draft(table, sourceKeyRef, "M05_E04", "review", "Correspondência de pessoa ausente."));
        }
        const rate = legacyM05Percent(table === "patio_split" ? row.ps_perc : row.ips_perc);
        if (rate.kind === "invalid") issues.push(draft(table, sourceKeyRef, "M05_E06", "blocking", "Percentual de split histórico inválido."));
        if (yardKey && rate.scaled !== null && !isTest) {
          const group = `${table}:${yardKey}`;
          splitSums.set(group, (splitSums.get(group) ?? 0n) + rate.scaled);
        }
      }
      // A escrita do original vem primeiro. O alvo persistente envolve toda a projeção numa transação.
      await target.archive(record);
      archived += 1;
      for (const issue of issues) { await target.hold(issue); held += 1; }
      const tableCounts = tables.find((item) => item.sourceTable === table)!;
      tableCounts.sourceKeys.push(sourceKeyRef);
      (issues.length > 0 ? tableCounts.heldKeys : tableCounts.preservedKeys).push(sourceKeyRef);
    }
  }
  for (const [group, sum] of splitSums) {
    if (sum === 100_000_000n) continue;
    const [table, yardKey] = group.split(":") as [LegacyM05Table, string];
    await target.hold(draft(table, legacyIssueKeyRef(input.sourceSystem, table, yardKey), "M05_E03", "review", "Soma histórica do split diverge de 100%."));
    held += 1;
  }
  return { archived, held, tables, payoutDecisions };
}

function companyColumn(table: LegacyM05Table): string {
  return { patios: "pa_empresa", patio_split: "ps_empresa", itens_planilha_setor_split: "ips_empresa", pessoas: "pe_empresa" }[table];
}

function nonZero(value: unknown): string | null {
  const normalized = value === null || value === undefined ? "" : String(value).trim();
  return normalized && normalized !== "0" ? normalized : null;
}

function isTestName(value: unknown): boolean {
  return typeof value === "string" && /(?:^|\s)teste(?:\s|$)|(?:^|\s)de teste(?:\s|$)/i.test(value.trim());
}

function draft(sourceTable: string, sourceKeyRef: string, issueCode: LegacyImportIssueCode, severity: LegacyImportIssueDraft["severity"], reason: string): LegacyImportIssueDraft {
  if (!LEGACY_IMPORT_ISSUE_CODES.includes(issueCode)) throw new Error("legacy_import_issue_code_not_allowed");
  return { sourceTable, sourceKeyRef, issueCode, severity, reason };
}
