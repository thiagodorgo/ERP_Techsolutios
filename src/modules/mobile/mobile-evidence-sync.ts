import { createHash } from "node:crypto";
import { isTransientDbError } from "../../database/transient-db-error.js";

import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { createDefaultFieldLocationService } from "../field-location/field-location.service.js";
import { env } from "../../config/env.js";
import { publicErrorMessage } from "../../infra/logging/public-error.js";
import { createDefaultWorkOrderService, type WorkOrderService } from "../work-orders/work-order.service.js";
import {
  ASSIGNMENT_CHANGED_CONFLICT_TYPE,
  ASSIGNMENT_CHANGED_NEXT_ACTION,
  isPreviouslyAssignedRefusal,
} from "../work-orders/work-order.types.js";
import type { CreateAcceptedResult, CreateMobileEvidenceInput, MobileEvidenceRecord } from "./mobile-evidence.types.js";
import { InMemoryMobileEvidenceRepository, MOBILE_EVIDENCE_METADATA_MAX_BYTES, type MobileEvidenceRepository } from "./mobile-evidence.repository.js";
import { createMobileEvidencePrismaRepository, resetMobileEvidencePrismaRepositoryForTests } from "./mobile-evidence-prisma.repository.js";

type RawRecord = Record<string, unknown>;

type EvidenceActionType =
  | "evidence.work_order_photo"
  | "evidence.work_order_signature"
  | "evidence.work_order_observation"
  | "evidence.field_photo"
  | "evidence.field_signature"
  | "evidence.field_observation";

type EvidenceScope = "work_order" | "field";
type EvidenceKind = "photo" | "signature" | "observation";
type EvidenceActionOutcome = "accepted" | "rejected" | "conflict" | "already_applied";

type MobileEvidenceAction = {
  readonly client_evidence_id: string;
  readonly type: string;
  readonly local_created_at: string;
  readonly payload: RawRecord;
};

type EvidenceServerState = {
  readonly evidence_id: string;
  readonly scope: EvidenceScope;
  readonly kind: EvidenceKind;
  readonly work_order_id?: string;
  readonly status: "metadata_registered";
  readonly metadata: RawRecord;
};

type MobileEvidenceActionResult = {
  readonly client_evidence_id: string;
  readonly type?: string;
  readonly status: EvidenceActionOutcome;
  readonly evidence_id?: string;
  readonly work_order_id?: string;
  readonly server_state?: EvidenceServerState;
  readonly error?: {
    readonly code: string;
    readonly reason: string;
    readonly message: string;
  };
  readonly conflict?: {
    readonly conflict_type: string;
    readonly server_id?: string;
    readonly local: RawRecord;
    readonly remote?: RawRecord;
    readonly next_action: string;
  };
};

export type MobileEvidenceSyncResponse = {
  readonly contract: {
    readonly name: "mobile_evidence_actions_sync";
    readonly version: "2026-06-15.b098e";
    readonly status: "partial";
  };
  readonly client_batch_id: string | null;
  readonly tenant_id: string;
  readonly server_time: string;
  readonly summary: {
    readonly received: number;
    readonly accepted: number;
    readonly rejected: number;
    readonly conflicts: number;
    readonly already_applied: number;
  };
  readonly accepted: readonly MobileEvidenceActionResult[];
  readonly rejected: readonly MobileEvidenceActionResult[];
  readonly conflicts: readonly MobileEvidenceActionResult[];
  readonly already_applied: readonly MobileEvidenceActionResult[];
};

const MAX_BATCH_SIZE = 50;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_EVIDENCE_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "application/pdf"]);
// B-EVIDENCIA-INDICE (§E1.3): a mesma expressão do CHECK do banco, menos o par da organização. Nome exato,
// sem diferenciar maiúsculas, em qualquer nível. O residual (espaço/unicode/fora da lista) é declarado no plano.
const UNSAFE_PAYLOAD_KEY_PATTERN =
  /^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data)$/i;
// A retirada do par da organização passa a não diferenciar maiúsculas e a pegar tenant-id/tenantid (§E1.3).
const TENANT_KEY_PATTERN = /^tenant[_-]?id$/i;
const MAX_CLIENT_EVIDENCE_ID_LENGTH = 255;
const EVIDENCE_INDEX_UNAVAILABLE_MESSAGE = "Evidence index is temporarily unavailable.";
// A mesma mensagem nos dois caminhos do 403 `user_required`: o ator sem usuário (abaixo) e a ação cujo
// usuário não tem linha nesta organização (§8.4, D13).
const USER_REQUIRED_MESSAGE = "User context is required.";

const defaultMobileEvidenceRepository = new InMemoryMobileEvidenceRepository();
let mobileEvidenceRepositoryOverride: MobileEvidenceRepository | undefined;
let prismaMobileEvidenceRepository: MobileEvidenceRepository | undefined;

// B-EVIDENCIA-INDICE (§4.1) — a escolha entre memória e banco segue `env.CORE_SAAS_PERSISTENCE`, como em
// `createDefaultWorkOrderAttachmentService`. O resolvedor é SÍNCRONO porque é valor padrão de parâmetro
// do sync e o upload o chama sem `await`; por isso o cliente do Prisma é importado SOB DEMANDA dentro do
// repositório (`createMobileEvidencePrismaRepository`), e nunca no import deste módulo — em modo memória
// nada aqui encosta em `src/database/prisma.ts`.
export function resolveMobileEvidenceRepository(): MobileEvidenceRepository {
  if (mobileEvidenceRepositoryOverride) {
    return mobileEvidenceRepositoryOverride;
  }
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    prismaMobileEvidenceRepository ??= createMobileEvidencePrismaRepository();
    return prismaMobileEvidenceRepository;
  }
  return defaultMobileEvidenceRepository;
}

export function getMobileEvidenceRepositoryForTests(): MobileEvidenceRepository {
  return resolveMobileEvidenceRepository();
}

export function setMobileEvidenceRepositoryForTests(repository: MobileEvidenceRepository | undefined): void {
  mobileEvidenceRepositoryOverride = repository;
}
const supportedActionTypes: readonly EvidenceActionType[] = [
  "evidence.work_order_photo",
  "evidence.work_order_signature",
  "evidence.work_order_observation",
  "evidence.field_photo",
  "evidence.field_signature",
  "evidence.field_observation",
];

export async function syncMobileEvidenceActions(
  actor: AuthenticatedActor | undefined,
  body: unknown,
  resolveService: () => Promise<WorkOrderService> = createDefaultWorkOrderService,
  repository: MobileEvidenceRepository = resolveMobileEvidenceRepository(),
): Promise<MobileEvidenceSyncResponse> {
  assertSyncActor(actor);
  const request = parseSyncRequest(body);
  const service = await resolveService();
  const accepted: MobileEvidenceActionResult[] = [];
  const rejected: MobileEvidenceActionResult[] = [];
  const conflicts: MobileEvidenceActionResult[] = [];
  const alreadyApplied: MobileEvidenceActionResult[] = [];

  try {
    for (const action of request.actions) {
      const fingerprintSha256 = createHash("sha256").update(fingerprintAction(action)).digest("hex");
      const existing = await repository.findByClientEvidenceId(actor.tenantId, actor.userId, action.client_evidence_id);

      if (existing) {
        if (existing.fingerprintSha256 === fingerprintSha256) {
          alreadyApplied.push({ ...buildEvidenceResult(existing), status: "already_applied" });
        } else {
          conflicts.push(buildIdempotencyConflict(action, buildEvidenceResult(existing)));
        }
        continue;
      }

      const result = await processAction(service, actor, action);
      if (result.status === "conflict") {
        conflicts.push(result);
        continue;
      }
      if (result.status !== "accepted" || !result.server_state) {
        rejected.push(result);
        continue;
      }

      const descriptor = describeAction(action.type as EvidenceActionType);
      const metadata = result.server_state.metadata;
      const input: CreateMobileEvidenceInput = {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        clientEvidenceId: action.client_evidence_id,
        actionType: action.type as EvidenceActionType,
        scope: descriptor.scope,
        kind: descriptor.kind,
        workOrderId: descriptor.scope === "work_order" && typeof metadata.work_order_id === "string" ? metadata.work_order_id : null,
        metadata,
        fingerprintSha256,
        localCreatedAt: new Date(action.local_created_at),
        fileStatus: descriptor.kind === "observation" ? "none" : "awaiting_file",
      };

      const created: CreateAcceptedResult = await repository.createAccepted(input);
      if (created.outcome === "invalid") {
        rejected.push({
          client_evidence_id: action.client_evidence_id,
          type: action.type,
          status: "rejected",
          ...(readWorkOrderId(action) ? { work_order_id: readWorkOrderId(action) } : {}),
          // §8.4 D13: a FK do ator recusa (o usuário não tem linha nesta organização) → a ação vai para
          // `rejected` com o mesmo 403 `user_required` do ator sem usuário, e o lote segue 200 `partial`.
          error:
            created.reason === "user_required"
              ? { code: "FORBIDDEN", reason: created.reason, message: USER_REQUIRED_MESSAGE }
              : { code: "BAD_REQUEST", reason: created.reason, message: metadataInvalidMessage(created.reason) },
        });
        continue;
      }
      if (created.outcome === "duplicate") {
        const winner = await repository.findByClientEvidenceId(actor.tenantId, actor.userId, action.client_evidence_id);
        if (!winner) {
          throw routeError(503, "SERVICE_UNAVAILABLE", "evidence_index_unavailable", EVIDENCE_INDEX_UNAVAILABLE_MESSAGE);
        }
        if (winner.fingerprintSha256 === fingerprintSha256) {
          alreadyApplied.push({ ...buildEvidenceResult(winner), status: "already_applied" });
        } else {
          conflicts.push(buildIdempotencyConflict(action, buildEvidenceResult(winner)));
        }
        continue;
      }
      accepted.push(buildEvidenceResult(created.record));
    }
  } catch (error) {
    if (isRouteLikeError(error)) throw error;
    throw routeError(503, "SERVICE_UNAVAILABLE", "evidence_index_unavailable", EVIDENCE_INDEX_UNAVAILABLE_MESSAGE);
  }

  return {
    contract: {
      name: "mobile_evidence_actions_sync",
      version: "2026-06-15.b098e",
      status: "partial",
    },
    client_batch_id: request.client_batch_id,
    tenant_id: actor.tenantId,
    server_time: new Date().toISOString(),
    summary: {
      received: request.actions.length,
      accepted: accepted.length,
      rejected: rejected.length,
      conflicts: conflicts.length,
      already_applied: alreadyApplied.length,
    },
    accepted,
    rejected,
    conflicts,
    already_applied: alreadyApplied,
  };
}

export function resetMobileEvidenceSyncRuntimeForTests(): void {
  defaultMobileEvidenceRepository.clear();
  mobileEvidenceRepositoryOverride = undefined;
  prismaMobileEvidenceRepository = undefined;
  resetMobileEvidencePrismaRepositoryForTests();
}

export function findMobileEvidenceSyncReceiptForUpload(
  actor: AuthenticatedActor,
  clientEvidenceId: string,
): {
  evidenceId: string;
  type?: string;
  // B-O6R-07c-b1 — o escopo que o servidor deu ao metadado (`work_order` | `field`); o upload decide por ele.
  scope?: EvidenceScope;
  workOrderId?: string;
} | undefined {
  const record = defaultMobileEvidenceRepository.findRecordSync(actor.tenantId, actor.userId, clientEvidenceId);
  if (!record) return undefined;

  return {
    evidenceId: `evidence:${record.tenantId}:${record.clientEvidenceId}`,
    type: record.actionType,
    scope: record.scope,
    workOrderId: typeof record.metadata.work_order_id === "string" ? record.metadata.work_order_id : undefined,
  };
}

function assertSyncActor(actor: AuthenticatedActor | undefined): asserts actor is AuthenticatedActor {
  if (!actor?.tenantId) {
    throw routeError(403, "FORBIDDEN", "tenant_required", "Tenant context is required.");
  }

  if (!actor.userId || actor.userId === "anonymous") {
    throw routeError(403, "FORBIDDEN", "user_required", USER_REQUIRED_MESSAGE);
  }

  if (actor.roles.length === 0) {
    throw routeError(403, "FORBIDDEN", "role_required", "Role is required.");
  }

  if (!hasAnyPermission(actor, ["work_orders:update", "field_location:send"])) {
    throw routeError(
      403,
      "FORBIDDEN",
      "permission_required",
      "One of these permissions is required: work_orders:update, field_location:send.",
    );
  }
}

function parseSyncRequest(body: unknown): {
  readonly client_batch_id: string | null;
  readonly actions: readonly MobileEvidenceAction[];
} {
  const record = asRecord(body, "body");

  if (!Array.isArray(record.actions)) {
    throw routeError(400, "BAD_REQUEST", "invalid_envelope", "actions must be an array.");
  }

  if (record.actions.length > MAX_BATCH_SIZE) {
    throw routeError(400, "BAD_REQUEST", "batch_too_large", `actions must contain at most ${MAX_BATCH_SIZE} items.`);
  }

  return {
    client_batch_id: parseOptionalString(record.client_batch_id),
    actions: record.actions.map(parseAction),
  };
}

function parseAction(value: unknown): MobileEvidenceAction {
  const record = asRecord(value, "action");
  const clientEvidenceId = parseRequiredString(record.client_evidence_id, "client_evidence_id");
  const type = parseRequiredString(record.type, "type");
  const localCreatedAt = parseRequiredString(record.local_created_at, "local_created_at");

  if (Number.isNaN(Date.parse(localCreatedAt))) {
    throw routeError(400, "BAD_REQUEST", "invalid_action", "local_created_at must be a valid ISO date.");
  }

  return {
    client_evidence_id: clientEvidenceId,
    type,
    local_created_at: localCreatedAt,
    payload: asRecord(record.payload, "payload"),
  };
}

// B-SAN3-17 (Emenda 1 da abertura 2.7): o ator consente com a localização? Mesma leitura do filtro ao vivo; qualquer
// erro vira `false` (falha fechada).
async function actorHasTrackingConsent(actor: AuthenticatedActor): Promise<boolean> {
  try {
    const service = await createDefaultFieldLocationService();
    return await service.hasOwnTrackingConsent({
      tenantId: actor.tenantId,
      userId: actor.userId,
      roles: actor.roles,
      permissions: actor.permissions,
    });
  } catch {
    return false;
  }
}

async function processAction(
  service: WorkOrderService,
  actor: AuthenticatedActor,
  action: MobileEvidenceAction,
): Promise<MobileEvidenceActionResult> {
  try {
    if (!isSupportedActionType(action.type)) {
      throw routeError(400, "BAD_REQUEST", "unsupported_action_type", "type is not supported.");
    }

    if (action.client_evidence_id.length > MAX_CLIENT_EVIDENCE_ID_LENGTH) {
      throw routeError(400, "BAD_REQUEST", "invalid_client_evidence_id", `client_evidence_id must not exceed ${MAX_CLIENT_EVIDENCE_ID_LENGTH} characters.`);
    }

    const descriptor = describeAction(action.type);
    assertActionPermission(actor, descriptor.scope);
    assertSafePayload(action.payload);
    // B-O6R-07c-b1 (Ω6R-SEC-002, as 3 entradas `evidence.work_order_*`) — a evidência DA OS mandada pelo papel de
    // campo passa pela porta da OS (`getForMutation`: 404/400 se a OS não existe nesta organização, depois o escopo
    // por objeto do 07a) ANTES de validar o metadado. O técnico que nunca foi da OS recebe `rejected`
    // `not_assigned_to_actor`; o ex-técnico, `conflicts[]` (`D2-07c`). Papel `tenant_wide` não cai no escopo (a mesma
    // regra de presença do 07a).
    //
    // Ciclo 2 (achado C3-A2, `D1-07c` "um critério só") — a OS tem de EXISTIR nesta organização para TODOS os papéis:
    // o `tenant_wide` passa pela mesma porta, que dele cobra os pátios (404 → `rejected not_found`, inclusive OS de outra organização, igual ao
    // inexistente). Antes, só o papel de campo consultava a OS, e a gestão registrava evidência de uma OS que não existe.
    //
    // Fora, e por quê (crítica, nota 7): os 3 `evidence.field_*` são evidência do PRÓPRIO técnico (permissão
    // `field_location:send`, classe `N` no instantâneo do censo). Um `work_order_id` no metadado deles é rótulo
    // livre, ecoado no recibo, que nada no servidor liga à OS (não há leitor de evidência por OS); escopá-lo seria
    // regra nova, não uma das 23 vias. O upload binário segue a mesma linha (ver `mobile-evidence-upload.ts`).
    if (descriptor.scope === "work_order") {
      const workOrderId = parseRequiredString(readWorkOrderId(action), "work_order_id");
      await service.getForMutation(actor, workOrderId); // OS-PATIO:app-evidencia
    }
    const metadata = validateAndNormalizeMetadata(action, descriptor.scope, descriptor.kind);
    if (metadata.gps !== undefined && !(await actorHasTrackingConsent(actor))) {
      delete metadata.gps;
    }
    if (Buffer.byteLength(JSON.stringify(metadata), "utf8") > MOBILE_EVIDENCE_METADATA_MAX_BYTES) {
      throw routeError(400, "BAD_REQUEST", "metadata_too_large", `metadata must not exceed ${MOBILE_EVIDENCE_METADATA_MAX_BYTES} bytes.`);
    }
    const evidenceId = `evidence:${actor.tenantId}:${action.client_evidence_id}`;

    return {
      client_evidence_id: action.client_evidence_id,
      type: action.type,
      status: "accepted",
      evidence_id: evidenceId,
      ...(typeof metadata.work_order_id === "string" ? { work_order_id: metadata.work_order_id } : {}),
      server_state: {
        evidence_id: evidenceId,
        scope: descriptor.scope,
        kind: descriptor.kind,
        ...(typeof metadata.work_order_id === "string" ? { work_order_id: metadata.work_order_id } : {}),
        status: "metadata_registered",
        metadata,
      },
    };
  } catch (error) {
    return actionErrorResult(action, error);
  }
}

function assertActionPermission(actor: AuthenticatedActor, scope: EvidenceScope): void {
  const permission = scope === "work_order" ? "work_orders:update" : "field_location:send";

  if (!actor.permissions.includes(permission)) {
    throw routeError(403, "FORBIDDEN", "permission_required", `One of these permissions is required: ${permission}.`);
  }
}

function validateAndNormalizeMetadata(
  action: MobileEvidenceAction,
  scope: EvidenceScope,
  kind: EvidenceKind,
): RawRecord {
  const payload = normalizePayload(action.payload);

  if (scope === "work_order") {
    payload.work_order_id = parseRequiredString(payload.work_order_id, "work_order_id");
  }

  if (kind === "observation") {
    const note = parseOptionalString(payload.note) ?? parseOptionalString(payload.caption);

    if (!note) {
      throw routeError(400, "BAD_REQUEST", "required_field", "note or caption is required.");
    }

    payload.note = note;
  } else {
    payload.file_name = parseSafeFileName(payload.file_name);
    payload.content_type = parseAllowedContentType(payload.content_type, scope === "work_order" && kind === "photo");
    payload.size_bytes = parseFileSize(payload.size_bytes);
    payload.sha256 = parseRequiredString(payload.sha256, "sha256");
  }

  if (kind === "signature") {
    payload.signer_name = parseRequiredString(payload.signer_name, "signer_name");
  }

  if (payload.gps !== undefined) {
    payload.gps = parseGps(payload.gps);
  }

  payload.kind = kind;
  return payload;
}

function describeAction(type: EvidenceActionType): { readonly scope: EvidenceScope; readonly kind: EvidenceKind } {
  return {
    scope: type.includes(".work_order_") ? "work_order" : "field",
    kind: type.endsWith("_photo") ? "photo" : type.endsWith("_signature") ? "signature" : "observation",
  };
}

function assertSafePayload(payload: RawRecord): void {
  const unsafeKey = findUnsafePayloadKey(payload);

  if (unsafeKey) {
    throw routeError(
      400,
      "BAD_REQUEST",
      "unsafe_payload",
      `${unsafeKey} is not accepted; this partial contract registers metadata only.`,
    );
  }
}

function findUnsafePayloadKey(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return value.map(findUnsafePayloadKey).find((key) => key !== undefined);
  }

  if (!isPlainRecord(value)) return undefined;

  for (const [key, nestedValue] of Object.entries(value)) {
    if (UNSAFE_PAYLOAD_KEY_PATTERN.test(key)) return key;

    const nestedUnsafeKey = findUnsafePayloadKey(nestedValue);
    if (nestedUnsafeKey) return nestedUnsafeKey;
  }

  return undefined;
}

function actionErrorResult(action: MobileEvidenceAction, error: unknown): MobileEvidenceActionResult {
  if (isTransientDbError(error)) {
    throw routeError(503, "SERVICE_UNAVAILABLE", "sync_busy", "O sistema está ocupado. Tente de novo em instantes.");
  }
  // B-O6R-07c-b1 (`D2-07c` = (d)) — o ex-técnico da OS: conflito à espera de um superior (`B-O6R-07c-b2`). Antes
  // deste bloco este lote não tinha ramo de conflito nenhum (emenda, M6).
  if (isPreviouslyAssignedRefusal(error) && isRouteLikeError(error)) {
    return {
      client_evidence_id: action.client_evidence_id,
      type: action.type,
      status: "conflict",
      ...(readWorkOrderId(action) ? { work_order_id: readWorkOrderId(action) } : {}),
      conflict: {
        conflict_type: ASSIGNMENT_CHANGED_CONFLICT_TYPE,
        server_id: readWorkOrderId(action),
        local: sanitizeActionForConflict(action),
        next_action: ASSIGNMENT_CHANGED_NEXT_ACTION,
      },
      error: {
        code: error.code,
        reason: error.reason,
        message: error.message,
      },
    };
  }

  const normalized = isRouteLikeError(error)
    ? error
    : routeError(
      400,
      "BAD_REQUEST",
      "invalid_action",
      publicErrorMessage(error, "Unexpected error."),
    );

  return {
    client_evidence_id: action.client_evidence_id,
    type: action.type,
    status: "rejected",
    ...(readWorkOrderId(action) ? { work_order_id: readWorkOrderId(action) } : {}),
    error: {
      code: normalized.code,
      reason: normalized.reason,
      message: normalized.message,
    },
  };
}

function buildIdempotencyConflict(
  action: MobileEvidenceAction,
  existingResult: MobileEvidenceActionResult,
): MobileEvidenceActionResult {
  return {
    client_evidence_id: action.client_evidence_id,
    type: action.type,
    status: "conflict",
    evidence_id: existingResult.evidence_id,
    ...(readWorkOrderId(action) ? { work_order_id: readWorkOrderId(action) } : {}),
    conflict: {
      conflict_type: "idempotency_payload_mismatch",
      server_id: existingResult.evidence_id,
      local: sanitizeActionForConflict(action),
      remote: {
        status: existingResult.status,
        type: existingResult.type,
        evidence_id: existingResult.evidence_id,
      },
      next_action: "drop_duplicate_or_create_new_client_evidence_id",
    },
    error: {
      code: "MOBILE_SYNC_CONFLICT",
      reason: "idempotency_payload_mismatch",
      message: "client_evidence_id was already applied with a different payload.",
    },
  };
}

function buildEvidenceResult(record: MobileEvidenceRecord): MobileEvidenceActionResult {
  const evidenceId = `evidence:${record.tenantId}:${record.clientEvidenceId}`;
  const echoWorkOrderId = typeof record.metadata.work_order_id === "string" ? record.metadata.work_order_id : undefined;
  return {
    client_evidence_id: record.clientEvidenceId,
    type: record.actionType,
    status: "accepted",
    evidence_id: evidenceId,
    ...(echoWorkOrderId ? { work_order_id: echoWorkOrderId } : {}),
    server_state: {
      evidence_id: evidenceId,
      scope: record.scope,
      kind: record.kind,
      ...(echoWorkOrderId ? { work_order_id: echoWorkOrderId } : {}),
      status: "metadata_registered",
      metadata: record.metadata,
    },
  };
}

function metadataInvalidMessage(reason: "metadata_too_large" | "metadata_not_storable"): string {
  return reason === "metadata_too_large"
    ? `metadata must not exceed ${MOBILE_EVIDENCE_METADATA_MAX_BYTES} bytes.`
    : "metadata cannot be stored.";
}

function fingerprintAction(action: MobileEvidenceAction): string {
  return JSON.stringify({
    type: action.type,
    payload: normalizePayload(action.payload),
  });
}

function sanitizeActionForConflict(action: MobileEvidenceAction): RawRecord {
  return {
    type: action.type,
    payload: normalizePayload(action.payload),
    local_created_at: action.local_created_at,
  };
}

function normalizePayload(record: RawRecord): RawRecord {
  return sortRecord(record);
}

function sortRecord(record: RawRecord): RawRecord {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !TENANT_KEY_PATTERN.test(key))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [key, normalizeValue(value)]),
  );
}

function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (isPlainRecord(value)) return sortRecord(value);
  return value;
}

function parseSafeFileName(value: unknown): string {
  const fileName = parseRequiredString(value, "file_name");

  if (fileName.includes("/") || fileName.includes("\\")) {
    throw routeError(400, "BAD_REQUEST", "invalid_file_name", "file_name must not contain a path.");
  }

  return fileName;
}

function parseAllowedContentType(value: unknown, allowPdf = false): string {
  const contentType = parseRequiredString(value, "content_type").toLowerCase();

  if (!ALLOWED_EVIDENCE_CONTENT_TYPES.has(contentType) || (contentType === "application/pdf" && !allowPdf)) {
    throw routeError(400, "BAD_REQUEST", "unsupported_content_type", "content_type must be image/jpeg, image/png or application/pdf.");
  }

  return contentType;
}

function parseFileSize(value: unknown): number {
  if (!Number.isInteger(value) || typeof value !== "number" || value <= 0) {
    throw routeError(400, "BAD_REQUEST", "invalid_size_bytes", "size_bytes must be a positive integer.");
  }

  if (value > MAX_UPLOAD_BYTES) {
    throw routeError(400, "BAD_REQUEST", "file_too_large", "size_bytes must not exceed 10 MB.");
  }

  return value;
}

function parseGps(value: unknown): RawRecord {
  const gps = asRecord(value, "gps");
  const lat = parseFiniteNumber(gps.lat, "gps.lat");
  const lng = parseFiniteNumber(gps.lng, "gps.lng");

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw routeError(400, "BAD_REQUEST", "invalid_gps", "gps coordinates are outside valid ranges.");
  }

  const accuracy = gps.accuracy_m === undefined ? undefined : parseNonNegativeNumber(gps.accuracy_m, "gps.accuracy_m");

  return {
    lat,
    lng,
    ...(accuracy === undefined ? {} : { accuracy_m: accuracy }),
  };
}

function parseFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw routeError(400, "BAD_REQUEST", "invalid_gps", `${field} must be a finite number.`);
  }

  return value;
}

function parseNonNegativeNumber(value: unknown, field: string): number {
  const number = parseFiniteNumber(value, field);

  if (number < 0) {
    throw routeError(400, "BAD_REQUEST", "invalid_gps", `${field} must be non-negative.`);
  }

  return number;
}

function parseRequiredString(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";

  if (!normalized) {
    throw routeError(400, "BAD_REQUEST", "required_field", `${field} is required.`);
  }

  return normalized;
}

function parseOptionalString(value: unknown): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || null;
}

function asRecord(value: unknown, field: string): RawRecord {
  if (isPlainRecord(value)) return value;
  throw routeError(400, "BAD_REQUEST", "invalid_envelope", `${field} must be an object.`);
}

function isPlainRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSupportedActionType(type: string): type is EvidenceActionType {
  return supportedActionTypes.includes(type as EvidenceActionType);
}

function readWorkOrderId(action: MobileEvidenceAction): string | undefined {
  return typeof action.payload.work_order_id === "string" ? action.payload.work_order_id : undefined;
}

function hasAnyPermission(
  actor: AuthenticatedActor,
  permissions: readonly ("work_orders:update" | "field_location:send")[],
): boolean {
  return permissions.some((permission) => actor.permissions.includes(permission));
}

function isRouteLikeError(error: unknown): error is {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
} {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    "code" in error &&
    "reason" in error &&
    "message" in error &&
    typeof error.statusCode === "number" &&
    typeof error.code === "string" &&
    typeof error.reason === "string" &&
    typeof error.message === "string"
  );
}

function routeError(statusCode: number, code: string, reason: string, message: string) {
  return { statusCode, code, reason, message };
}
