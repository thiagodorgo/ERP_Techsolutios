import { createHash } from "node:crypto";

import { roundToDecimalPrecision } from "./inventory.calculations.js";
import { InventoryError, custodyOfMovement, type StockMovement } from "./inventory.types.js";

export const MATERIAL_QUANTITY_CORRECTION_SOURCE = "work_order_material_correction";

export type MaterialQuantityCorrectionInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly clientActionId: string;
  readonly itemId: string;
  readonly workOrderId: string;
  readonly sourceClientActionIds: readonly string[];
  readonly quantity: number;
  readonly reason: string;
};

export type MaterialCorrectionMetadata = {
  readonly fingerprint: string;
  readonly deltas: Readonly<Record<string, number>>;
};

export type MaterialCorrectionRecord = { readonly movement: StockMovement; readonly metadata: MaterialCorrectionMetadata };
export type MaterialQuantityCorrectionResult = { readonly movement: StockMovement; readonly alreadyApplied: boolean };

export function materialCorrectionError(reason: string): InventoryError {
  return new InventoryError(409, "MATERIAL_CORRECTION_CONFLICT", reason, "A correção não pôde ser aplicada; confira o lançamento e tente novamente.");
}

export function correctionFingerprint(input: MaterialQuantityCorrectionInput): string {
  return createHash("sha256").update(JSON.stringify([
    input.tenantId, input.userId, input.itemId, input.workOrderId,
    [...input.sourceClientActionIds].sort(), input.quantity, input.reason,
  ])).digest("hex");
}

export function correctionReplay(
  input: MaterialQuantityCorrectionInput, records: readonly MaterialCorrectionRecord[],
): MaterialQuantityCorrectionResult | undefined {
  const record = records.find(({ movement }) => movement.sourceId === input.clientActionId);
  if (!record) return undefined;
  if (record.metadata.fingerprint !== correctionFingerprint(input)) throw materialCorrectionError("idempotency_payload_mismatch");
  return { movement: record.movement, alreadyApplied: true };
}

export function effectiveMaterialQuantity(source: StockMovement, records: readonly MaterialCorrectionRecord[]): number {
  return roundToDecimalPrecision(-source.quantidadeSinalizada - records.reduce((sum, record) => sum + (record.metadata.deltas[source.id] ?? 0), 0));
}

export function materialReversalQuantity(source: StockMovement, records: readonly MaterialCorrectionRecord[]): number {
  if (source.sourceType === MATERIAL_QUANTITY_CORRECTION_SOURCE) throw materialCorrectionError("correct_quantity_instead_of_reverse");
  return source.sourceType === "work_order_material"
    ? effectiveMaterialQuantity(source, records)
    : roundToDecimalPrecision(-source.quantidadeSinalizada);
}

/** Calculado sob a trava do item; nenhum lançamento anterior é alterado. */
export function planMaterialQuantityCorrection(
  input: MaterialQuantityCorrectionInput,
  sources: readonly StockMovement[],
  records: readonly MaterialCorrectionRecord[],
  reversed: ReadonlySet<string>,
) {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 0 || !input.reason.trim() || input.reason.length > 500 ||
      sources.length === 0 || sources.length !== input.sourceClientActionIds.length) throw materialCorrectionError("invalid_correction");
  const ordered = [...sources].sort((a, b) => a.id.localeCompare(b.id));
  const custody = custodyOfMovement(ordered[0]!);
  const deltas: Record<string, number> = {};
  for (const [index, source] of ordered.entries()) {
    if (source.tenantId !== input.tenantId || source.itemId !== input.itemId || source.workOrderId !== input.workOrderId ||
        source.createdBy !== input.userId || source.sourceType !== "work_order_material" || !source.sourceId ||
        !input.sourceClientActionIds.includes(source.sourceId) || reversed.has(source.id) ||
        JSON.stringify(custodyOfMovement(source)) !== JSON.stringify(custody)) throw materialCorrectionError("material_source_mismatch");
    const current = effectiveMaterialQuantity(source, records);
    if (current < 0) throw materialCorrectionError("material_quantity_inconsistent");
    deltas[source.id] = roundToDecimalPrecision(current - (index === 0 ? input.quantity : 0));
  }
  return {
    custody,
    signedQuantity: roundToDecimalPrecision(Object.values(deltas).reduce((sum, value) => sum + value, 0)),
    metadata: { fingerprint: correctionFingerprint(input), deltas } satisfies MaterialCorrectionMetadata,
  };
}
