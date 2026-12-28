// B-LEG-M05-02 02a — resolvedor PURO das duas alíquotas vigentes do repasse (plano R1.1, CA-05, T-05).
// Recebe as vigências já carregadas por organização e por pátio; não faz I/O nem resolve autoridade.
// O 422 approved_rule_required continua válido somente para a emissão fiscal: aqui, ausência eficaz
// devolve ZERO_PAYOUT_TAX_SNAPSHOT. Imposto de nota vem da vigência da organização; o municipal vem da
// vigência do pátio quando houver, senão da organização (herança grupo → pátio, EM-M05-decisoes-do-dono).
// Mais de uma candidata eficaz no nível vencedor é recusada antes de qualquer escrita.
import { normalizePercentage } from "./payout-shares.js";
import { ZERO_PAYOUT_TAX_SNAPSHOT, type PayoutTaxSnapshot, type TenantPayoutTaxSetting, type YardPayoutTaxSetting } from "./payout-tax-setting.types.js";
import { PayoutError } from "./payout.types.js";

function payoutTaxInvalid(reason: string): PayoutError {
  return new PayoutError(422, reason, reason);
}
function payoutTaxAmbiguous(): PayoutError {
  return new PayoutError(409, "payout_tax_setting_ambiguous", "payout_tax_setting_ambiguous");
}
/** Vigência eficaz: [validFrom, validTo); validTo null é aberta. Mesma convenção do resolvedor fiscal histórico. */
function isEffective(validFrom: Date, validTo: Date | null, businessDate: Date): boolean {
  return validFrom <= businessDate && (validTo === null || businessDate < validTo);
}
/** Rejeita ambiguidade no nível vencedor: mais de uma vigência eficaz no mesmo nível falha fechada. */
function singleWinner<T extends { readonly id: string }>(candidates: readonly T[]): T | undefined {
  if (candidates.length > 1) throw payoutTaxAmbiguous();
  return candidates[0];
}

export function resolvePayoutTaxSnapshot(
  tenantSettings: readonly TenantPayoutTaxSetting[],
  yardSettings: readonly YardPayoutTaxSetting[],
  businessDate: Date,
): PayoutTaxSnapshot {
  if (!(businessDate instanceof Date) || Number.isNaN(businessDate.getTime())) {
    throw payoutTaxInvalid("invalid_business_date");
  }
  const tenantCandidates = tenantSettings.filter((setting) => isEffective(setting.validFrom, setting.validTo, businessDate));
  const yardCandidates = yardSettings.filter((setting) => isEffective(setting.validFrom, setting.validTo, businessDate));
  if (tenantCandidates.length === 0 && yardCandidates.length === 0) return ZERO_PAYOUT_TAX_SNAPSHOT;
  const tenant = singleWinner(tenantCandidates);
  const yard = singleWinner(yardCandidates);
  const municipal = yard ?? tenant;
  return {
    invoiceRate: tenant ? normalizePercentage(tenant.invoiceTaxRate) : ZERO_PAYOUT_TAX_SNAPSHOT.invoiceRate,
    municipalRate: municipal ? normalizePercentage(municipal.municipalTaxRate) : ZERO_PAYOUT_TAX_SNAPSHOT.municipalRate,
    invoiceSettingId: tenant?.id ?? null,
    municipalSettingId: municipal?.id ?? null,
  };
}
