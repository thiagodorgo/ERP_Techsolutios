// B-LEG-M05-05 F1 — acervo e espera. A projeção não escreve dinheiro vivo.
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import { LEGACY_IMPORT_ISSUE_CODES, type LegacyImportIssueDraft, type LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import type { LegacyColumnInventoryRow } from "../legacy-column-plan.js";
import type { LegacyReconciliationSnapshot } from "../reconciliation.types.js";
import type { YardPayoutProfile } from "../../payouts/payout.types.js";
import { assertPayoutProfileShares } from "../../payouts/payout-shares.js";
import { compileLegacyM05ColumnPlan, LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES, legacyM05Percent, type LegacyM05Table } from "./m05.js";

import { m05YardSourceKey, type M05RecordYard } from "./m05-yard-link.js";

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
  archive(record: LegacyHistoricalRecordInput, yard?: M05RecordYard): Promise<void | "yard_conflict">;
  /** Um elemento por mapa exato. Um destino ausente conta para detectar ambiguidade. */
  resolveRecordYards?(sourceKey: string): Promise<readonly (M05RecordYard | null)[]>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
  hasMap(sourceTable: string, sourceKey: string): Promise<boolean>;
  /** Resolve a chave legada do pátio no UUID do Yard mapeado (target_model = 'Yard'), ou null. */
  resolveYardId(sourceKey: string): Promise<string | null>;
  /** B-PATIO-FILIAL-OBRIGATORIA — filial do pátio do ERP. Alvo sem o método conta como filial desconhecida (fecha). */
  resolveYardBranchId?(yardId: string): Promise<string | null>;
  /** Perfil ACTIVE do pátio, ou null quando não há perfil vigente. */
  findActiveYardPayoutProfile(yardId: string): Promise<YardPayoutProfile | null>;
  /**
   * B-LEG-M05-05 F2b — configuração fiscal efetiva da organização do ator, lida UMA vez na mesma transação que decide
   * a DRAFT (porta `listFiscalConfigurationInTransaction`), com o dia de negócio capturado uma vez pela projeção.
   */
  loadFiscalProfile(): Promise<M05FiscalProfile>;
};

// Forma local (estrutural) da regra de imposto que o M05 lê: o caminho de carga não importa o módulo fiscal, nem por tipo
// (B-LEG-M14-05 C2/C4). A compatibilidade com a regra fiscal real é checada pelo compilador no leitor injetado
// (`legacy-import-m05-tax-reader.ts`), que fica fora do grafo do importador.
export type M05TaxLevel = "MUNICIPAL" | "STATE" | "FEDERAL";
export type M05TaxRule = {
  readonly yardId?: string;
  readonly scopeType: string;
  readonly taxLevel: M05TaxLevel;
  readonly ratePercent: string;
  readonly status: string;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string;
  readonly approvedBy?: string;
  readonly approvedAt?: Date;
};

export type M05FiscalProfile = { readonly businessDate: string; readonly taxRules: readonly M05TaxRule[] };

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
        branchId = input.sourceOrganizationMap?.[company]?.toLowerCase() ?? null;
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
      if (isTest) issues.push(draft(table, sourceKeyRef, "M05_E02", "info", "Linha de teste preservada no acervo e fora dos totais financeiros."));
      let divergent = false;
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
        // A-03: pátio apagado no legado fica só no acervo; não decide repasse nem gera pendência de recebedor.
        if (!isDeletedYard(row.pa_apagado)) {
          const yardId = await target.resolveYardId(sourceKey);
          // B-PATIO-FILIAL-OBRIGATORIA: pátio cuja filial não é a do de-para não decide repasse nenhum.
          if (yardId) {
            const yardBranchId = (await target.resolveYardBranchId?.(yardId))?.toLowerCase() ?? null;
            if (yardBranchId !== branchId) {
              divergent = true;
              issues.push(draft(table, sourceKeyRef, "PATIO_FILIAL_DIVERGENTE", "blocking", "Filial do pátio no ERP diferente da empresa do sistema antigo."));
            }
          }
          const payoutProfile = yardId && !divergent
            ? usableYardPayoutProfile(await target.findActiveYardPayoutProfile(yardId))
            : null;
          if (divergent) {
            // Só a pendência; o original segue para o acervo abaixo.
          } else if (payoutProfile?.receiptMode === "PLATFORM_ACCOUNT") {
            // F2b (EM-1456-C): ISS/ICMS do legado contra o perfil fiscal efetivo; divergente ou ausente não cria DRAFT.
            if (m05FiscalProfileAllowsDraft(await target.loadFiscalProfile(), yardId as string, row.pa_iss, row.pa_icms)) {
              payoutDecisions.push({ kind: "draft", sourceKey, yardId: yardId as string, profileId: payoutProfile.id });
            } else {
              issues.push(draft(table, sourceKeyRef, "M05_E06", "blocking", "Perfil fiscal do pátio ausente, ambíguo ou divergente do legado."));
            }
          } else if (payoutProfile?.receiptMode === "CARD_MACHINE_MANUAL") {
            payoutDecisions.push({ kind: "card_machine", sourceKey });
          } else {
            issues.push(draft(table, sourceKeyRef, "M05_E07", "blocking", "Falta definir recebedor: regra de repasse do pátio não cadastrada."));
          }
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
      const linkKey = m05YardSourceKey(table, row);
      let yard: M05RecordYard | undefined;
      let yardNeedsReview = false;
      if (linkKey !== null && !divergent && target.resolveRecordYards) {
        const matches = await target.resolveRecordYards(linkKey);
        const match = matches.length === 1 ? matches[0] : null;
        if (match && (!branchId || !match.branchId || branchId === match.branchId)) {
          yard = match;
        } else {
          yardNeedsReview = true;
        }
      }
      const archiveResult = await target.archive(record, yard);
      if ((yardNeedsReview || archiveResult === "yard_conflict")
        && !issues.some((issue) => issue.reason === "Correspondência de pátio ausente.")) {
        issues.unshift(draft(table, sourceKeyRef, "M05_E04", "review", "Correspondência de pátio ausente."));
      }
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

// Perfil válido = PLATFORM_ACCOUNT com partes que somam 100% ou CARD_MACHINE_MANUAL sem partes. Inválido conta como ausente
// (M05_E07): o importador nunca escolhe recebedor, nunca conserta perfil.
function usableYardPayoutProfile(profile: YardPayoutProfile | null): YardPayoutProfile | null {
  if (!profile || profile.status !== "ACTIVE") return null;
  if (profile.receiptMode === "CARD_MACHINE_MANUAL") return profile.shares.length === 0 ? profile : null;
  try {
    assertPayoutProfileShares(profile.shares);
    return profile;
  } catch {
    return null;
  }
}

function isDeletedYard(value: unknown): boolean {
  return typeof value === "string" && value.trim().toUpperCase() === "S";
}

// EM-1456-C: mesmo predicado e mesmos desempates do resolvedor fiscal (fiscal-document.service.ts `resolveTaxRule`), com o
// nível do imposto como parâmetro: ACTIVE, aprovada, vigente no dia de negócio, pátio antes de grupo, zero/múltiplas falham.
export function selectM05EffectiveTaxRule<R extends M05TaxRule>(
  rules: readonly R[],
  yardId: string,
  taxLevel: M05TaxLevel,
  businessDate: string,
): R | null {
  const applicable = rules.filter(
    (rule) =>
      rule.taxLevel === taxLevel &&
      rule.status === "ACTIVE" &&
      rule.approvedBy &&
      rule.approvedAt &&
      (!rule.effectiveFrom || rule.effectiveFrom <= businessDate) &&
      (!rule.effectiveTo || rule.effectiveTo > businessDate),
  );
  const yardRules = applicable.filter((rule) => rule.yardId === yardId);
  const candidates = yardRules.length > 0 ? yardRules : applicable.filter((rule) => rule.scopeType === "GROUP");
  return candidates.length === 1 ? candidates[0]! : null;
}

// ISS (MUNICIPAL) e ICMS (STATE): vazio herda o perfil efetivo; preenchido tem de ser IGUAL em decimal exato (milionésimos,
// sem arredondamento). Perfil ausente, ambíguo, com taxa ilegível, ou valor legado ilegível/diferente: não cria DRAFT.
export function m05FiscalProfileAllowsDraft(profile: M05FiscalProfile, yardId: string, legacyIss: unknown, legacyIcms: unknown): boolean {
  return m05TaxMatches(profile, yardId, "MUNICIPAL", legacyIss) && m05TaxMatches(profile, yardId, "STATE", legacyIcms);
}

function m05TaxMatches(profile: M05FiscalProfile, yardId: string, taxLevel: M05TaxLevel, legacyValue: unknown): boolean {
  const rule = selectM05EffectiveTaxRule(profile.taxRules, yardId, taxLevel, profile.businessDate);
  if (!rule) return false;
  const ruleScaled = fiscalRateToMillionths(rule.ratePercent);
  if (ruleScaled === null) return false;
  const legacy = legacyM05Percent(legacyValue);
  if (legacy.kind === "empty") return true;
  if (legacy.scaled === null) return false;
  const legacyScaled = legacy.scaled;
  return legacyScaled === ruleScaled;
}

function fiscalRateToMillionths(value: string): bigint | null {
  const match = /^(\d{1,3})(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > 6) return null;
  return BigInt(match[1]!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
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
