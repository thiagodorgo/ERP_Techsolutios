// Leitura pura do valor comprovado no resumo do sistema antigo. Mora à parte porque o importador também a usa, e o caminho
// de carga não pode depender do módulo de cobrança (`tests/legacy-import-no-external-effect.test.ts`). Sem import.

export function readBatchSettledAmount(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== "object") return;
  const proof = (raw as Record<string, unknown>).batchReceipt;
  if (proof === null || typeof proof !== "object") return;
  const { settledAmount } = proof as Record<string, unknown>;
  if (typeof settledAmount === "string" && /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(settledAmount)) {
    return settledAmount;
  }
}

/** Zero só vem de um recibo conciliado ou da prova de que nada foi cobrado. */
export function readConferenceEvidenceAmount(raw: unknown): string | undefined {
  const receipt = readBatchSettledAmount(raw);
  if (receipt !== undefined) return receipt;
  if (hasNothingBilledProof(raw)) return "0.00";
}

export function hasNothingBilledProof(raw: unknown): boolean {
  return raw !== null && typeof raw === "object" && (raw as Record<string, unknown>).batchNothingBilled === true;
}
