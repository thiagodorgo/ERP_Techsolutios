import type { WorkOrderRepository } from "./work-order.repository.js";
import { WorkOrderError, type WorkOrder } from "./work-order.types.js";

// B-REQUISITOS-DE-CRIACAO (F1) — a criação da OS é UMA unidade: o pátio é conferido de novo na hora de gravar, e a OS, as
// vistorias, o evento e, no app, o recibo do envio ficam todos, ou nada fica. Aqui moram só os tipos e as funções puras; as
// consultas são métodos do repositório de OS, na transação dele.

export type ConfirmCreationYardInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly yardId: string | null;
};

export type ClaimCreateReceiptInput = {
  readonly tenantId: string;
  readonly receiptKey: string;
  readonly actorUserId: string;
};

export type CompleteCreateReceiptInput = ClaimCreateReceiptInput & { readonly resultRef: string };

export type WorkOrderCreateReceipt = { readonly actorUserId: string; readonly resultRef: string | null };

export type WorkOrderCreateUnit = Pick<WorkOrderRepository, "nextCode" | "create" | "createEvent"> & {
  /** Confere, sob trava, que o pátio segue ativo e no alcance da pessoa. Vem antes de tudo o que a unidade grava da OS. */
  confirmCreationYard(input: ConfirmCreationYardInput): Promise<void>;
  /** Reserva a chave do envio. Já reservada: `WorkOrderCreateAlreadyClaimedError`. */
  claimCreateReceipt(input: ClaimCreateReceiptInput): Promise<void>;
  completeCreateReceipt(input: CompleteCreateReceiptInput): Promise<void>;
};

/** O que o envio de uma OS pelo app virou. */
export type FieldCreateOutcome =
  | { readonly kind: "accepted"; readonly workOrder: WorkOrder }
  /** Reenvio: a OS já existe. `workOrder` só vem se a pessoa ainda a enxerga. */
  | { readonly kind: "already_applied"; readonly workOrderId: string; readonly workOrder?: WorkOrder }
  | { readonly kind: "payload_mismatch"; readonly workOrderId: string }
  | { readonly kind: "other_actor" };

export const WORK_ORDER_CREATE_ACTION_TYPE = "work_order.create";
export const CREATE_CODE_ATTEMPTS = 3;

// 161 caracteres: nenhum id antigo (até 160) começa com o prefixo inteiro, e o das despesas é outro. Mesma tabela, chaves
// que não se confundem. A chave é por organização; a pessoa é conferida como dona do recibo.
const CREATE_RECEIPT_KEY_PREFIX = "work-order-create-v1/".padEnd(161, "~");

export function buildCreateReceiptKey(clientActionId: string): string {
  return CREATE_RECEIPT_KEY_PREFIX + JSON.stringify([clientActionId]);
}

export function buildCreateReceiptRef(workOrderId: string, contentHash: string): string {
  return `${workOrderId}:${contentHash}`;
}

export function parseCreateReceiptRef(resultRef: string | null): { readonly workOrderId: string; readonly contentHash: string } | undefined {
  const [workOrderId, contentHash, ...rest] = (resultRef ?? "").split(":");
  return workOrderId && contentHash && rest.length === 0 ? { workOrderId, contentHash } : undefined;
}

export function isSameCreateContent(recorded: string, received: string): boolean {
  return recorded === received; // OS-PATIO-CRIA:conteudo
}

/** Outro envio com a mesma chave venceu. A transação está abortada: quem trata relê o recibo fora dela. */
export class WorkOrderCreateAlreadyClaimedError extends Error {
  constructor() {
    super("This work order creation was already claimed.");
    this.name = "WorkOrderCreateAlreadyClaimedError";
  }
}

export function yardRequiredError(): WorkOrderError {
  return new WorkOrderError(422, "WORK_ORDER_UNPROCESSABLE", "yard_required", "Escolha o pátio responsável por esta ordem de serviço.");
}

/** Fora do alcance, inativo, de outra organização e inexistente respondem igual. */
export function yardNotAvailableError(): WorkOrderError {
  return new WorkOrderError(422, "WORK_ORDER_UNPROCESSABLE", "yard_not_available", "Este pátio não está disponível para você.");
}

export function workOrderCreateBusyError(): WorkOrderError {
  return new WorkOrderError(
    503,
    "WORK_ORDER_UNAVAILABLE",
    "work_order_create_busy",
    "Não foi possível criar a ordem de serviço agora. Nada foi gravado. Tente de novo.",
  );
}

/** A recusa que a pessoa resolve escolhendo o pátio: no app é conflito, e a OS fica no aparelho. */
export function isYardChoiceRefusal(error: unknown): error is WorkOrderError {
  return error instanceof WorkOrderError && (error.reason === "yard_required" || error.reason === "yard_not_available");
}

type DriverCause = { readonly code?: unknown; readonly originalCode?: unknown; readonly constraint?: unknown; readonly originalMessage?: unknown };
type DatabaseError = {
  readonly code?: unknown;
  readonly meta?: { readonly code?: unknown; readonly target?: unknown; readonly driverAdapterError?: { readonly cause?: DriverCause } };
  readonly cause?: DriverCause;
};

function databaseErrorCodes(error: unknown): unknown[] {
  if (typeof error !== "object" || error === null) return [];
  const record = error as DatabaseError;
  const causes = [record.meta?.driverAdapterError?.cause, record.cause];
  return [record.code, record.meta?.code, ...causes.flatMap((cause) => [cause?.code, cause?.originalCode])];
}

/** A unicidade violada, nas formas do Prisma: lista de colunas ou nome do índice. Vazio quando não é violação de unicidade. */
export function violatedUniqueKey(error: unknown): string {
  if (!databaseErrorCodes(error).some((code) => code === "P2002" || code === "23505")) return "";
  const record = error as DatabaseError;
  const describe = (value: unknown): string => (Array.isArray(value) ? value.join(",") : typeof value === "string" ? value : "");
  const fromCause = (cause: DriverCause | undefined): string[] => {
    const constraint = cause?.constraint as { readonly fields?: unknown; readonly index?: unknown } | undefined;
    return [describe(constraint?.fields), describe(constraint?.index), describe(cause?.originalMessage)];
  };
  return [describe(record.meta?.target), ...fromCause(record.meta?.driverAdapterError?.cause), ...fromCause(record.cause)]
    .filter(Boolean)
    .join(" | ");
}

export function isWorkOrderCodeCollision(error: unknown): boolean {
  const key = violatedUniqueKey(error);
  return key.includes("work_orders_tenant_id_code_key") || /(^| )tenant_id,code( |$)/.test(key);
}

export function isCreateReceiptCollision(error: unknown): boolean {
  const key = violatedUniqueKey(error);
  return key.includes("mobile_action_receipts_pkey") || /(^| )tenant_id,client_action_id( |$)/.test(key);
}

/** P2028: a transação passou do prazo · 55P03: a trava não veio a tempo. Nada foi gravado, e repetir é seguro. */
export function isCreateWaitExpired(error: unknown): boolean {
  return databaseErrorCodes(error).some((code) => code === "P2028" || code === "55P03");
}
