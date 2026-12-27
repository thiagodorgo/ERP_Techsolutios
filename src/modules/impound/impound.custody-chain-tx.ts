import type { Prisma, PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { computeEventHash, genesisHash } from "./impound.hashchain.js";
import { ImpoundError, type CanonicalValue, type CustodyEvent, type CustodyEventDraft, type CustodyEventType } from "./impound.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export type LockedProcessRow = {
  readonly status: string;
  readonly yard_id: string | null;
  readonly entered_at: Date | null;
  readonly frozen_at: Date | null;
  readonly voided_at?: Date | null;
  // B-LEG-M12-12C — a data declarada na criação vira entered_at na recepção (lida sob a MESMA trava).
  readonly declared_entered_at: Date | null;
  readonly custody_seq_head: number;
  readonly custody_hash_head: string | null;
};

// B-GRV-VEICULO-CUSTODIA-VIRADA (ERRATA CX-0912, E-CX-03/E-CX-04; D-DONO-1812-RESPOSTAS-MANHA item 4) — porta
// ÚNICA da entrada e da saída datadas do legado na cadeia assinada: evento LEGACY_IMPORT pelo MESMO núcleo
// `insertCustodyEventTx` (seq, prev_hash, hash, âncora do processo e cross-anchor em audit_logs, na transação do chamador).
// Idempotente pela chave determinística (sistema + passagem + tipo + instante): replay devolve o evento existente sem
// avançar o head nem criar outro cross-anchor; o índice único parcial `custody_events_legacy_import_event_key` é o
// árbitro sob corrida. Payload só com a allowlist; nenhuma regra da FSM muda (o status do processo não é tocado).
export async function appendLegacyImportEventOnce(client: PrismaExecutor, input: {
  readonly tenantId: string;
  readonly processId: string;
  readonly sourceSystem: string;
  readonly episodeSourceKey: string;
  readonly vehicleSourceKey: string;
  readonly legacyEventType: "ENTRY" | "EXIT" | "SALE";
  readonly occurredAt: Date;
  readonly actorId?: string | null;
}): Promise<{ readonly outcome: "created" | "existing"; readonly event: CustodyEvent }> {
  const locked = await lockCustodyProcessTx(client, input.tenantId, input.processId);
  if (!locked) {
    throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
  }
  const occurredAtIso = input.occurredAt.toISOString();
  const legacyEventKey = createHash("sha256")
    .update(JSON.stringify([input.sourceSystem, input.episodeSourceKey, input.legacyEventType, occurredAtIso]))
    .digest("hex");
  const found = await client.custodyEvent.findFirst({
    where: {
      tenant_id: input.tenantId,
      type: "LEGACY_IMPORT",
      AND: [
        { payload: { path: ["source_system"], equals: input.sourceSystem } },
        { payload: { path: ["legacy_event_key"], equals: legacyEventKey } },
      ],
    },
  });
  const existing = found === null ? null : mapEvent(found);
  if (existing !== null) return { outcome: "existing", event: existing };
  const appended = await insertCustodyEventTx(client, input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
    type: "LEGACY_IMPORT",
    payload: {
      source: "legacy",
      source_system: input.sourceSystem,
      episode_source_key: input.episodeSourceKey,
      legacy_event_key: legacyEventKey,
      legacy_event_type: input.legacyEventType,
      vehicle_source_key: input.vehicleSourceKey,
    },
    occurredAt: input.occurredAt,
    actorId: input.actorId ?? undefined,
  });
  return { outcome: "created", event: appended.event };
}

// SELECT ... FOR UPDATE do processo — serializa appends concorrentes no MESMO processo (anti-corrida da FSM).
export async function lockCustodyProcessTx(client: PrismaExecutor, tenantId: string, processId: string): Promise<LockedProcessRow | undefined> {
  const rows = await client.$queryRaw<LockedProcessRow[]>`
    SELECT status, yard_id, entered_at, frozen_at, declared_entered_at, custody_seq_head, custody_hash_head
    FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    FOR UPDATE
  `;
  return rows[0];
}

// O NÚCLEO transacional do append (I2): computa seq/prev/hash, INSERE o evento (P2002 no seq → 409), atualiza
// a âncora custody_seq_head/custody_hash_head e grava o cross-anchor em audit_logs (store INDEPENDENTE) —
// tudo na MESMA tx. Pressupõe que o processo já está travado (createProcess acaba de criar; append/transition
// já rodaram lockProcess).
export async function insertCustodyEventTx(
  client: PrismaExecutor,
  tenantId: string,
  processId: string,
  headSeq: number,
  headHash: string | null,
  draft: CustodyEventDraft,
) {
  const seq = headSeq + 1;
  const prevHash = headHash ?? genesisHash(tenantId, processId);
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
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "concurrent_custody_append", "A concurrent custody append raced this one; retry.");
    }
    throw translateImpoundError(error);
  }

  const updated = await client.impoundProcess.update({
    where: { id: processId, tenant_id: tenantId },
    data: { custody_seq_head: seq, custody_hash_head: hash },
    include: { financial_institution: { select: { id: true, name: true } } },
  });

  // Cross-anchor (I2): store append-only INDEPENDENTE. Sem PII (só processId/seq/hash) — forjar passa a exigir
  // adulterar DOIS stores auditados na mesma janela.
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

  return { process: updated, event: mapEvent(eventRow) };
}

type EventRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly seq: number;
  readonly type: string;
  readonly payload: unknown;
  readonly occurred_at: Date;
  readonly actor_id: string | null;
  readonly prev_hash: string;
  readonly hash: string;
  readonly created_at: Date;
};

export function mapEvent(record: EventRecord): CustodyEvent {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    seq: record.seq,
    type: record.type as CustodyEventType,
    payload: record.payload as CanonicalValue,
    occurredAt: record.occurred_at,
    actorId: record.actor_id ?? undefined,
    prevHash: record.prev_hash,
    hash: record.hash,
    createdAt: record.created_at,
  };
}

// P2002 (unique) → 409 conforme a chave; P2003 (FK) → 400 com a referência inválida.
export function invalidProfileReference(): ImpoundError {
  return new ImpoundError(400, "IMPOUND_INVALID", "invalid_profile_reference", "The referenced jurisdiction profile does not exist for this tenant.");
}

export function translateImpoundError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    const target = errorTarget(error);
    if (target.includes("service_order")) {
      return new ImpoundError(409, "IMPOUND_CONFLICT", "duplicate_service_order", "A custody process already exists for this service order.");
    }
    if (target.includes("seq")) {
      return new ImpoundError(409, "IMPOUND_CONFLICT", "concurrent_custody_append", "A concurrent custody append raced this one; retry.");
    }
    return new ImpoundError(409, "IMPOUND_CONFLICT", "duplicate", "A record with this natural key already exists.");
  }
  if (isPrismaError(error, "P2003")) {
    const target = errorTarget(error);
    // B-LEG-M12-12C (EM1) — o tipo de veículo lido pelo serviço deixou de existir antes do INSERT (apagado no meio):
    // a FK composta recusa e nada é gravado; a resposta aponta o campo, como a recusa do tipo inexistente.
    if (target.includes("vehicle_type")) {
      return new ImpoundError(422, "IMPOUND_INVALID", "vehicle_type_not_found", "O tipo de veículo não existe mais nesta organização.", "vehicleTypeId");
    }
    if (target.includes("profile")) {
      return invalidProfileReference();
    }
    if (target.includes("yard")) {
      return new ImpoundError(400, "IMPOUND_INVALID", "invalid_yard_reference", "The referenced yard does not exist for this tenant.");
    }
    if (target.includes("service_order")) {
      return new ImpoundError(400, "IMPOUND_INVALID", "invalid_service_order_reference", "The referenced service order does not exist for this tenant.");
    }
    if (target.includes("actor")) {
      return new ImpoundError(400, "IMPOUND_INVALID", "invalid_actor_reference", "The referenced actor does not exist for this tenant.");
    }
    return new ImpoundError(400, "IMPOUND_INVALID", "invalid_reference", "A referenced record does not exist for this tenant.");
  }
  return error;
}

export function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

// Detecção ampla da violação de UNIQUE no INSERT do evento (pg 23505 → P2002; ou o índice cru).
export function isUniqueViolation(error: unknown): boolean {
  if (isPrismaError(error, "P2002")) return true;
  if (typeof error !== "object" || error === null) return false;
  const record = error as { readonly code?: unknown; readonly meta?: Record<string, unknown>; readonly message?: unknown };
  const haystack = `${String(record.code ?? "")} ${String(record.meta?.code ?? "")} ${String(record.meta?.message ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return haystack.includes("23505") || haystack.includes("custody_events_tenant_id_process_id_seq_key");
}

// Colhe TODAS as strings/números do meta (recursivo) — o driver adapter aninha o nome da constraint/colunas em
// meta.driverAdapterError.cause.{originalMessage,constraint.fields}, que um Object.values raso perderia.
export function errorTarget(error: unknown): string {
  const meta = (error as { readonly meta?: unknown }).meta ?? {};
  const parts: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (value === null || value === undefined || depth > 5) return;
    if (typeof value === "string" || typeof value === "number") {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (typeof value === "object") {
      for (const item of Object.values(value as Record<string, unknown>)) walk(item, depth + 1);
    }
  };
  walk(meta, 0);
  return parts.join(" ").toLowerCase();
}
