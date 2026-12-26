export function sanitizeLegacyCardRow(
  row: Readonly<Record<string, unknown>>,
  table?: string,
  occurrences?: Array<{ table: string; column: string }>,
): Record<string, unknown>;
export function isLegacyPaymentCredential(table: string, column: string): boolean;
