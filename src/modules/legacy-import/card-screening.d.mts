export function sanitizeLegacyCardRow(
  row: Readonly<Record<string, unknown>>,
  table?: string,
  occurrences?: Array<{ table: string; column: string }>,
): Record<string, unknown>;
export const CC_JSON_DERIVED_FIELDS: readonly ["card_last4"];
export function legacyCarrierFormatClass(column: string, table?: string): "cnpj_cpf" | "phone" | "boleto_line" | "nfe_key" | "protocol" | "none";
export function isLegacyPaymentCredential(table: string, column: string): boolean;
