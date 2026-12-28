// B-LEG-IMPRESSOS-F2d (P-F2-1 = A) — planejador puro do "modelo do termo" na carga do legado. No sistema antigo o título
// da PRF saía para a empresa de código 2; aqui ele passa ao emitente: a filial do de-para ou o pátio sem filial.
import type { TermTemplate } from "../../branches/branch.types.js";

export const LEGACY_PRF_COMPANY_CODE = "2";
export const LEGACY_PRF_TERM_TEMPLATE: TermTemplate = "PRF";

export type LegacyTermTemplateHeld = {
  readonly sourceTable: "empresas";
  readonly sourceKey: string;
  readonly reason: "term_template_branch_shared" | "term_template_company_unmapped";
};

export type LegacyTermTemplatePlan = {
  readonly prfBranchId: string | null;
  /** Pátios da empresa 2. Só recebe o modelo quem estiver no ERP sem filial (quem grava confere). */
  readonly prfYardSourceKeys: readonly string[];
  readonly held: readonly LegacyTermTemplateHeld[];
};

export function planLegacyTermTemplates(input: {
  readonly sourceOrganizationMap: Readonly<Record<string, string>>;
  readonly patioRows: readonly Readonly<Record<string, unknown>>[];
}): LegacyTermTemplatePlan {
  const entries = Object.entries(input.sourceOrganizationMap).map(([code, branchId]) => [code.trim(), branchId] as const);
  const branchId = entries.find(([code]) => code === LEGACY_PRF_COMPANY_CODE)?.[1];
  const hold = (reason: LegacyTermTemplateHeld["reason"]) =>
    ({ sourceTable: "empresas", sourceKey: LEGACY_PRF_COMPANY_CODE, reason }) as const;
  if (!branchId) return { prfBranchId: null, prfYardSourceKeys: [], held: [hold("term_template_company_unmapped")] };

  const prfYardSourceKeys = [...new Set(
    input.patioRows
      .filter((row) => String(row.pa_empresa ?? "").trim() === LEGACY_PRF_COMPANY_CODE)
      .map((row) => String(row.pa_id ?? "").trim())
      .filter(Boolean),
  )];
  const companyCodesForBranch = [...new Set(
    entries.filter(([, target]) => target.toLowerCase() === branchId.toLowerCase()).map(([code]) => code),
  )];
  // Marcar poria o título da PRF nos termos da outra empresa: a escolha passa ao cadastro da filial.
  if (companyCodesForBranch.length > 1) {
    return { prfBranchId: null, prfYardSourceKeys, held: [hold("term_template_branch_shared")] };
  }
  return { prfBranchId: branchId, prfYardSourceKeys, held: [] };
}
