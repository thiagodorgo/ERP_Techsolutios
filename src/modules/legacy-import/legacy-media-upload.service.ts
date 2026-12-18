// B-GRV-MIGRACAO-MIDIA (B-GRV-M14-01C, F1 reduzida + F4) — serviço do envio da virada por link temporário multipart.
// Contrato: Emenda 2 do plano B-LEG-M14-01C (itens 1–9) com os deltas D1–D5 do plano B-GRV-MIGRACAO-MIDIA.
//   - reserva idempotente por organização + upload_id + client_action_id; payload divergente = 409, sem chamar a AWS;
//   - E/S da AWS sempre FORA de transação; cada mudança de estado é CAS pelo estado lido;
//   - `ready` só depois de CompleteMultipartUpload único e da leitura do objeto em stream com tamanho e SHA-256 iguais;
//   - retenção (§25 = B): nenhum caminho apaga objeto nem linha; abort descarta só partes de envio não concluído;
//   - envio parado há 7 dias (item 16 do dono, 18/12) vira `expired` e tem as partes abortadas;
//   - log só com a allowlist `action`, `status`, `part_count`, `size_bytes`, `reason`, `upload_id`.

import { createLogger } from "../../infra/logging/logger.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { LegacyMediaMultipartGateway } from "./media/legacy-media-multipart-upload.js";
import type { LegacyMediaUploadRepository } from "./legacy-media-upload.repository.js";
import {
  LEGACY_MEDIA_UPLOAD_ABANDON_AFTER_MS,
  LEGACY_MEDIA_UPLOAD_PERMISSION,
  LegacyMediaUploadError,
  isFinalUploadStatus,
  type CompleteLegacyMediaUploadPart,
  type LegacyMediaUploadReason,
  type LegacyMediaUploadRow,
  type LegacyMediaUploadStatus,
  type ManifestTransfer,
  type ReserveLegacyMediaUploadInput,
} from "./legacy-media-upload.types.js";

export type LegacyMediaUploadLogEntry = {
  readonly action: string;
  readonly status?: LegacyMediaUploadStatus;
  readonly part_count?: number;
  readonly size_bytes?: number;
  readonly reason?: LegacyMediaUploadReason;
  readonly upload_id?: string;
};

const LOG_FIELDS = ["action", "status", "part_count", "size_bytes", "reason", "upload_id"] as const;

export type LegacyMediaUploadServiceOptions = {
  readonly now?: () => Date;
  readonly log?: (entry: LegacyMediaUploadLogEntry) => void;
};

const defaultLogger = createLogger();

/** Allowlist positiva: só os 6 campos entram na linha de log, qualquer outro é descartado. */
export function redactUploadLogEntry(entry: Record<string, unknown>): LegacyMediaUploadLogEntry {
  const out: Record<string, unknown> = {};
  for (const field of LOG_FIELDS) if (entry[field] !== undefined) out[field] = entry[field];
  return out as LegacyMediaUploadLogEntry;
}

/** Chave opaca do objeto: organização + envio, sem nome de arquivo nem dado pessoal (decisoes-dono.md:749). */
export function legacyMediaUploadStorageKey(tenantId: string, uploadId: string): string {
  return `legacy-media-uploads/${tenantId}/${uploadId}`;
}

const EXPIRABLE: ReadonlySet<LegacyMediaUploadStatus> = new Set(["initiating", "uploading"]);

export class LegacyMediaUploadService {
  private readonly now: () => Date;
  private readonly logEntry: (entry: LegacyMediaUploadLogEntry) => void;

  constructor(
    private readonly repository: LegacyMediaUploadRepository,
    private readonly gateway: LegacyMediaMultipartGateway,
    options: LegacyMediaUploadServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.logEntry = options.log ?? ((entry) => defaultLogger.info(entry, "legacy media upload"));
  }

  private log(entry: LegacyMediaUploadLogEntry): void {
    this.logEntry(redactUploadLogEntry(entry));
  }

  private authorize(actor: AuthenticatedActor): void {
    if (!actor.tenantId || !actor.permissions.includes(LEGACY_MEDIA_UPLOAD_PERMISSION) || !actor.roles.includes("tenant_admin")) {
      throw new LegacyMediaUploadError(403, "permission_required");
    }
  }

  private async load(actor: AuthenticatedActor, uploadId: string): Promise<LegacyMediaUploadRow> {
    const row = await this.repository.find(actor.tenantId, uploadId);
    if (!row) throw new LegacyMediaUploadError(404, "upload_not_found");
    return row;
  }

  /** Lê a linha e, se o envio ficou parado além do prazo, abandona-o antes de responder (item 16 do dono). */
  private async current(actor: AuthenticatedActor, uploadId: string): Promise<LegacyMediaUploadRow> {
    const row = await this.load(actor, uploadId);
    if (EXPIRABLE.has(row.status) && row.expiresAt.getTime() <= this.now().getTime()) {
      return (await this.expireRow(actor.tenantId, row, actor.userId)) ?? (await this.load(actor, uploadId));
    }
    return row;
  }

  async reserve(actor: AuthenticatedActor, input: ReserveLegacyMediaUploadInput): Promise<LegacyMediaUploadRow> {
    this.authorize(actor);
    const reserved = await this.repository.reserve(actor.tenantId, actor.userId, {
      ...input,
      storageKey: legacyMediaUploadStorageKey(actor.tenantId, input.uploadId),
      expiresAt: new Date(this.now().getTime() + LEGACY_MEDIA_UPLOAD_ABANDON_AFTER_MS),
    });
    const existing = reserved === "conflict" ? null : reserved.row;
    if (existing === null || !sameContract(existing, input)) {
      throw new LegacyMediaUploadError(409, "upload_action_conflict");
    }
    let row = existing;
    if (row.status === "initiating") row = await this.startMultipart(actor, row);
    this.log({ action: "reserve", status: row.status, size_bytes: row.expectedSizeBytes, upload_id: row.uploadId });
    return row;
  }

  private async startMultipart(actor: AuthenticatedActor, row: LegacyMediaUploadRow): Promise<LegacyMediaUploadRow> {
    // Falha da AWS aqui deixa a linha em `initiating`: o mesmo pedido retoma depois, sem segunda linha.
    const storageUploadId = await this.gateway.create({ storageKey: row.storageKey, contentType: row.contentType });
    const attached = await this.repository.attachStorageUpload(actor.tenantId, row.uploadId, storageUploadId, actor.userId);
    if (attached) return attached;
    // Outra reserva concorrente ligou o seu multipart primeiro: descarta as partes (vazias) deste e devolve o vencedor.
    await this.gateway.abort({ storageKey: row.storageKey, storageUploadId }).catch(() => undefined);
    return this.load(actor, row.uploadId);
  }

  async status(actor: AuthenticatedActor, uploadId: string): Promise<LegacyMediaUploadRow> {
    this.authorize(actor);
    const row = await this.current(actor, uploadId);
    if (row.status !== "uploading" || row.storageUploadId === null) return row;
    const parts = await this.gateway.listParts({ storageKey: row.storageKey, storageUploadId: row.storageUploadId });
    return (await this.repository.recordParts(actor.tenantId, uploadId, parts, actor.userId)) ?? (await this.load(actor, uploadId));
  }

  async presign(
    actor: AuthenticatedActor,
    uploadId: string,
    partNumber: number,
    checksumSha256: string,
  ): Promise<{ readonly row: LegacyMediaUploadRow; readonly url: string; readonly expiresAt: Date }> {
    this.authorize(actor);
    const row = await this.current(actor, uploadId);
    assertOpen(row);
    const signed = await this.gateway.presignPart({
      storageKey: row.storageKey,
      storageUploadId: row.storageUploadId as string,
      partNumber,
      checksumSha256,
    });
    this.log({ action: "presign", status: row.status, part_count: 1, upload_id: row.uploadId });
    return { row, url: signed.url, expiresAt: signed.expiresAt };
  }

  async complete(
    actor: AuthenticatedActor,
    uploadId: string,
    parts: readonly CompleteLegacyMediaUploadPart[],
  ): Promise<LegacyMediaUploadRow> {
    this.authorize(actor);
    const row = await this.current(actor, uploadId);
    // Replay de `ready`: o mesmo resultado, sem segunda conclusão nem leitura na AWS.
    if (row.status === "ready") return row;
    if (row.status === "verifying") return this.verify(actor, row);
    assertOpen(row);
    const verifying = await this.repository.transition({
      tenantId: actor.tenantId,
      uploadId,
      from: ["uploading"],
      to: "verifying",
      actorUserId: actor.userId,
      parts,
    });
    if (!verifying) throw new LegacyMediaUploadError(409, "upload_verifying");
    try {
      await this.gateway.complete({ storageKey: row.storageKey, storageUploadId: row.storageUploadId as string, parts });
    } catch (error) {
      // Falha antes da verificação: volta a `uploading` (retomável); nunca `ready`.
      await this.repository.transition({ tenantId: actor.tenantId, uploadId, from: ["verifying"], to: "uploading", actorUserId: actor.userId });
      this.log({ action: "complete", status: "uploading", part_count: parts.length, reason: "storage_unavailable", upload_id: uploadId });
      throw error;
    }
    return this.verify(actor, verifying);
  }

  private async verify(actor: AuthenticatedActor, row: LegacyMediaUploadRow): Promise<LegacyMediaUploadRow> {
    const measured = await this.gateway.hashObjectStream({ storageKey: row.storageKey });
    // Objeto ainda não visível: a linha fica em `verifying` e o mesmo pedido de conclusão retoma a conferência.
    if (measured === null) throw new LegacyMediaUploadError(409, "upload_verifying");
    const digest = measured.sha256;
    let reason: LegacyMediaUploadReason | null = null;
    if (measured.sizeBytes !== row.expectedSizeBytes) reason = "size_mismatch";
    else if (digest !== row.expectedSha256) reason = "sha256_mismatch";
    if (reason !== null) {
      // O objeto recebido NÃO é apagado (§25 = B): a linha vira `failed` e o envio precisa de um upload_id novo.
      await this.repository.transition({ tenantId: actor.tenantId, uploadId: row.uploadId, from: ["verifying"], to: "failed", actorUserId: actor.userId });
      this.log({ action: "complete", status: "failed", size_bytes: measured.sizeBytes, reason, upload_id: row.uploadId });
      throw new LegacyMediaUploadError(409, reason);
    }
    const ready = await this.repository.transition({
      tenantId: actor.tenantId,
      uploadId: row.uploadId,
      from: ["verifying"],
      to: "ready",
      actorUserId: actor.userId,
      completedAt: this.now(),
    });
    const final = ready ?? (await this.load(actor, row.uploadId));
    if (final.status !== "ready") throw new LegacyMediaUploadError(409, "upload_final");
    this.log({ action: "complete", status: final.status, part_count: final.completedParts.length, size_bytes: measured.sizeBytes, upload_id: final.uploadId });
    return final;
  }

  async abort(actor: AuthenticatedActor, uploadId: string): Promise<LegacyMediaUploadRow> {
    this.authorize(actor);
    const row = await this.load(actor, uploadId);
    if (isFinalUploadStatus(row.status)) {
      throw new LegacyMediaUploadError(409, "upload_final");
    }
    if (row.status === "verifying") throw new LegacyMediaUploadError(409, "upload_verifying");
    const aborted = await this.repository.transition({
      tenantId: actor.tenantId,
      uploadId,
      from: [row.status],
      to: "aborted",
      actorUserId: actor.userId,
    });
    if (!aborted) throw new LegacyMediaUploadError(409, "upload_verifying");
    await this.discardParts(aborted, "abort");
    this.log({ action: "abort", status: aborted.status, upload_id: aborted.uploadId });
    return aborted;
  }

  /** Varredura da organização: envio parado além do prazo vira `expired` (a linha fica; só as partes são descartadas). */
  async expireStale(tenantId: string, now: Date = this.now()): Promise<number> {
    let expired = 0;
    for (const row of await this.repository.listStale(tenantId, now)) {
      if (await this.expireRow(tenantId, row, null, now)) expired += 1;
    }
    return expired;
  }

  private async expireRow(tenantId: string, row: LegacyMediaUploadRow, actorUserId: string | null, now: Date = this.now()) {
    const expired = await this.repository.transition({
      tenantId,
      uploadId: row.uploadId,
      from: [...EXPIRABLE],
      to: "expired",
      actorUserId,
      expiredBy: now,
    });
    if (expired) {
      await this.discardParts(expired, "expire");
      this.log({ action: "expire", status: expired.status, upload_id: expired.uploadId });
    }
    return expired;
  }

  private async discardParts(row: LegacyMediaUploadRow, action: string): Promise<void> {
    if (row.storageUploadId === null) return;
    try {
      await this.gateway.abort({ storageKey: row.storageKey, storageUploadId: row.storageUploadId });
    } catch {
      // A regra de ciclo de vida do bucket (AbortIncompleteMultipartUpload, 7 dias) limpa o que sobrar.
      this.log({ action, status: row.status, reason: "storage_unavailable", upload_id: row.uploadId });
    }
  }

  /**
   * Portão do manifesto (F1 reduzida, CA-08): o lote só segue quando cada transferência declarada é desta
   * organização e deste lote, está `ready` e bate em tamanho e SHA-256. Só leitura: nenhuma escrita.
   */
  async assertManifestTransfersReady(
    actor: AuthenticatedActor,
    importBatchId: string,
    transfers: readonly ManifestTransfer[],
  ): Promise<{ readonly ready: number }> {
    this.authorize(actor);
    const rows = await this.repository.findMany(actor.tenantId, transfers.map((transfer) => transfer.uploadId));
    const byId = new Map(rows.map((row) => [row.uploadId, row]));
    for (const transfer of transfers) {
      const row = byId.get(transfer.uploadId);
      // Envio de outra organização é invisível (RLS) e conta como ausente.
      if (!row || row.importBatchId !== importBatchId) throw new LegacyMediaUploadError(409, "transfer_not_ready");
      if (row.status !== "ready") {
        throw new LegacyMediaUploadError(409, "transfer_not_ready");
      }
      if (row.expectedSizeBytes !== transfer.sizeBytes || row.expectedSha256 !== transfer.sha256) {
        throw new LegacyMediaUploadError(409, "transfer_mismatch");
      }
    }
    return { ready: transfers.length };
  }
}

function sameContract(row: LegacyMediaUploadRow, input: ReserveLegacyMediaUploadInput): boolean {
  return (
    row.clientActionId === input.clientActionId &&
    row.importBatchId === input.importBatchId &&
    row.expectedSizeBytes === input.expectedSizeBytes &&
    row.expectedSha256 === input.expectedSha256 &&
    row.contentType === input.contentType
  );
}

function assertOpen(row: LegacyMediaUploadRow): void {
  if (row.status === "expired") throw new LegacyMediaUploadError(409, "upload_expired");
  if (row.status === "uploading" && row.storageUploadId !== null) return;
  if (row.status === "ready" || row.status === "failed" || row.status === "aborted") {
    throw new LegacyMediaUploadError(409, "upload_final");
  }
  throw new LegacyMediaUploadError(409, "upload_not_open");
}
