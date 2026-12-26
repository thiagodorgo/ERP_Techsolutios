import type { Prisma } from "@prisma/client";
import { FieldDispatchError } from "./field-dispatch.types.js";

const ACTION = "field_dispatch.status_change";
export type MobileStageReceiptInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly fingerprint: string;
  readonly dispatchId: string;
};
export type MobileStageResult = {
  readonly kind: "accepted" | "already_applied";
  readonly dispatchId: string;
  readonly workOrderId: string;
};
type ReceiptClient = Pick<Prisma.TransactionClient, "mobileActionReceipt">;

function conflict(): never {
  throw new FieldDispatchError(409, "MOBILE_SYNC_CONFLICT", "idempotency_payload_mismatch", "client_action_id is already in use.");
}

export async function findMobileStageReceipt(tx: ReceiptClient, input: MobileStageReceiptInput): Promise<MobileStageResult | undefined> {
  const receipt = await tx.mobileActionReceipt.findUnique({ where: { tenant_id_client_action_id: { tenant_id: input.tenantId, client_action_id: input.clientActionId } } });
  if (!receipt) return undefined;
  if (receipt.actor_user_id !== input.actorUserId || receipt.action_type !== ACTION || receipt.status !== "processed" || !receipt.result_ref) conflict();
  let result: { fingerprint?: unknown; dispatchId?: unknown; workOrderId?: unknown };
  try { result = JSON.parse(receipt.result_ref) as typeof result; } catch { return conflict(); }
  if (!result || result.fingerprint !== input.fingerprint || result.dispatchId !== input.dispatchId || typeof result.workOrderId !== "string") conflict();
  return { kind: "already_applied", dispatchId: input.dispatchId, workOrderId: result.workOrderId };
}

// Chamar somente dentro da transação que grava a etapa. A chave única serializa concorrentes;
// qualquer falha do efeito ou da finalização deve reverter também a reserva.
export async function withMobileStageReceipt(
  tx: ReceiptClient,
  input: MobileStageReceiptInput,
  effect: () => Promise<{ readonly dispatchId: string; readonly workOrderId: string }>,
): Promise<MobileStageResult> {
  const claimed = await tx.mobileActionReceipt.createMany({
    data: { tenant_id: input.tenantId, client_action_id: input.clientActionId, actor_user_id: input.actorUserId, action_type: ACTION, status: "processing" },
    skipDuplicates: true,
  });
  if (claimed.count === 0) {
    const previous = await findMobileStageReceipt(tx, input);
    if (!previous) conflict();
    return previous;
  }
  const result = await effect();
  if (result.dispatchId !== input.dispatchId) throw new Error("Mobile stage receipt dispatch mismatch");
  await tx.mobileActionReceipt.update({
    where: { tenant_id_client_action_id: { tenant_id: input.tenantId, client_action_id: input.clientActionId } },
    data: { status: "processed", processed_at: new Date(), result_ref: JSON.stringify({ fingerprint: input.fingerprint, ...result }) },
  });
  return { kind: "accepted", ...result };
}
