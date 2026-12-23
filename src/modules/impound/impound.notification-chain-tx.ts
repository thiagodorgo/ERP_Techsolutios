// B-LEG-M08-05 (E4.3) — a trava do processo e o append do CustodyEvent NOTIFICATION, extraídos de
// `PrismaNotificationRepository` SEM mudar o comportamento, para o repositório de envios encadear `dispatched`,
// `returned` e `dispatch_voided` na MESMA transação da linha. Arquivo próprio para não criar ciclo de import entre
// o repositório de notificações e o de envios.
import type { Prisma, PrismaClient } from "@prisma/client";

import { computeEventHash, genesisHash } from "./impound.hashchain.js";
import { NotificationError } from "./impound.notifications.types.js";
import type { CanonicalValue, CustodyEventType } from "./impound.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export type LockedProcessRow = {
  readonly custody_seq_head: number;
  readonly custody_hash_head: string | null;
};

export type AppendedNotificationEvent = {
  readonly id: string;
  readonly seq: number;
  readonly hash: string;
  readonly payload: CanonicalValue;
};

// SELECT ... FOR UPDATE do processo — serializa appends concorrentes no MESMO processo (anti-corrida da cadeia) e,
// no novo envio, a leitura da maior sequência (§3.2 regra 2).
export async function lockProcessTx(client: PrismaExecutor, tenantId: string, processId: string): Promise<LockedProcessRow | undefined> {
  const rows = await client.$queryRaw<LockedProcessRow[]>`
    SELECT custody_seq_head, custody_hash_head
    FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    FOR UPDATE
  `;
  return rows[0];
}

// RÉPLICA FIEL de charge-prisma.repository.ts:appendChargeEventTx (reusando as PURAS): computa seq/prev/hash,
// INSERE o custody_event NOTIFICATION (P2002 no seq → 409), atualiza a âncora custody_seq_head/custody_hash_head
// e grava o cross-anchor em audit_logs (MESMA action/entity/metadata do impound → o verifyChain reconcilia e
// continua `valid` após NOTIFICATION intercalado). §2.8: payload/audit SEM recipient_ref/PII/tenant_id — a carga
// chega pronta (allowlist de `buildNotificationEventPayload` ou de `buildDispatchEventPayload`).
export async function appendNotificationEventTx(
  client: PrismaExecutor,
  tenantId: string,
  processId: string,
  head: LockedProcessRow,
  payload: CanonicalValue,
  occurredAt: Date,
  actorId?: string,
): Promise<AppendedNotificationEvent> {
  const draft: { readonly type: CustodyEventType; readonly payload: CanonicalValue; readonly occurredAt: Date; readonly actorId?: string } = {
    type: "NOTIFICATION",
    payload,
    occurredAt,
    actorId,
  };
  const seq = head.custody_seq_head + 1;
  const prevHash = head.custody_hash_head ?? genesisHash(tenantId, processId);
  const hash = computeEventHash({
    prevHash,
    seq,
    type: draft.type,
    payload: draft.payload,
    occurredAt: draft.occurredAt,
    actorId: draft.actorId ?? null,
  });
  let eventRow;
  try {
    eventRow = await client.custodyEvent.create({
      data: {
        tenant_id: tenantId,
        process_id: processId,
        seq,
        type: draft.type,
        payload: draft.payload as Prisma.InputJsonValue,
        occurred_at: draft.occurredAt,
        actor_id: draft.actorId ?? null,
        prev_hash: prevHash,
        hash,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new NotificationError(409, "NOTIFICATION_CONFLICT", "concurrent_custody_append", "A concurrent custody append raced this one; retry.");
    }
    throw error;
  }
  // Mantém a âncora do agregado sincronizada com a cadeia (denuncia DELETE da ponta).
  await client.impoundProcess.update({
    where: { id: processId },
    data: { custody_seq_head: seq, custody_hash_head: hash },
  });
  await client.auditLog.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: draft.actorId ?? null,
      action: "impound.custody_event.appended",
      entity: "custody_event",
      entity_id: eventRow.id,
      metadata: { processId, seq, hash },
    },
  });
  return { id: eventRow.id, seq, hash, payload: draft.payload };
}

export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { readonly code?: unknown; readonly meta?: Record<string, unknown>; readonly message?: unknown };
  if (record.code === "P2002") return true;
  const haystack = `${String(record.code ?? "")} ${String(record.meta?.code ?? "")} ${String(record.meta?.message ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return haystack.includes("23505") || haystack.includes("process_notifications_kind_idem_key") || haystack.includes("custody_events_tenant_id_process_id_seq_key");
}
