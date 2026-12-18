// B-GRV-MIGRACAO-MIDIA — persistência do andamento do envio da virada. Toda consulta é tenant-first
// (`{ tenant_id, upload_id }`) dentro de `withTenantRls`; toda mudança de estado é CAS pelo estado lido. Não existe
// operação de apagar linha (§25 = B, decisoes-dono.md:726): o estado final fica para sempre.

import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  CompleteLegacyMediaUploadPart,
  LegacyMediaUploadPart,
  LegacyMediaUploadRow,
  LegacyMediaUploadStatus,
  ReserveLegacyMediaUploadInput,
} from "./legacy-media-upload.types.js";

export type LegacyMediaUploadDraft = ReserveLegacyMediaUploadInput & {
  readonly storageKey: string;
  readonly expiresAt: Date;
};

/** `conflict` = o `upload_id` existe e não é visível nesta organização (chave primária de outra). */
export type ReserveOutcome = { readonly row: LegacyMediaUploadRow; readonly created: boolean } | "conflict";

export interface LegacyMediaUploadRepository {
  reserve(tenantId: string, actorUserId: string, draft: LegacyMediaUploadDraft): Promise<ReserveOutcome>;
  find(tenantId: string, uploadId: string): Promise<LegacyMediaUploadRow | null>;
  findMany(tenantId: string, uploadIds: readonly string[]): Promise<readonly LegacyMediaUploadRow[]>;
  /** CAS `initiating → uploading`, só se ainda não houver id do multipart. */
  attachStorageUpload(tenantId: string, uploadId: string, storageUploadId: string, actorUserId: string): Promise<LegacyMediaUploadRow | null>;
  /** Só com a linha em `uploading`. */
  recordParts(tenantId: string, uploadId: string, parts: readonly LegacyMediaUploadPart[], actorUserId: string): Promise<LegacyMediaUploadRow | null>;
  /** CAS genérico de estado; `from` é o estado lido. */
  transition(input: {
    readonly tenantId: string;
    readonly uploadId: string;
    readonly from: readonly LegacyMediaUploadStatus[];
    readonly to: LegacyMediaUploadStatus;
    readonly actorUserId: string | null;
    readonly parts?: readonly CompleteLegacyMediaUploadPart[];
    readonly completedAt?: Date;
    readonly expiredBy?: Date;
  }): Promise<LegacyMediaUploadRow | null>;
  /** Envios não finais com prazo vencido (candidatos a `expired`). */
  listStale(tenantId: string, now: Date): Promise<readonly LegacyMediaUploadRow[]>;
}

const STALE_STATUSES: readonly LegacyMediaUploadStatus[] = ["initiating", "uploading"];

type PrismaRow = {
  upload_id: string;
  tenant_id: string;
  client_action_id: string;
  import_batch_id: string;
  storage_upload_id: string | null;
  storage_key: string;
  expected_size_bytes: bigint;
  expected_sha256: string;
  content_type: string;
  status: string;
  completed_parts: Prisma.JsonValue;
  expires_at: Date;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function partsFromJson(value: Prisma.JsonValue): LegacyMediaUploadPart[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return [];
    const part = item as Record<string, unknown>;
    if (typeof part.part_number !== "number" || typeof part.etag !== "string") return [];
    return [{
      partNumber: part.part_number,
      etag: part.etag,
      checksumSha256: typeof part.checksum_sha256 === "string" ? part.checksum_sha256 : "",
      sizeBytes: typeof part.size_bytes === "number" ? part.size_bytes : null,
    }];
  });
}

function partsToJson(parts: readonly (CompleteLegacyMediaUploadPart | LegacyMediaUploadPart)[]): Prisma.InputJsonValue {
  return parts.map((part) => ({
    part_number: part.partNumber,
    etag: part.etag,
    checksum_sha256: part.checksumSha256,
    size_bytes: "sizeBytes" in part ? part.sizeBytes : null,
  }));
}

function toRow(row: PrismaRow): LegacyMediaUploadRow {
  return {
    uploadId: row.upload_id,
    tenantId: row.tenant_id,
    clientActionId: row.client_action_id,
    importBatchId: row.import_batch_id,
    storageUploadId: row.storage_upload_id,
    storageKey: row.storage_key,
    expectedSizeBytes: Number(row.expected_size_bytes),
    expectedSha256: row.expected_sha256,
    contentType: row.content_type,
    status: row.status as LegacyMediaUploadStatus,
    completedParts: partsFromJson(row.completed_parts),
    expiresAt: row.expires_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export class PrismaLegacyMediaUploadRepository implements LegacyMediaUploadRepository {
  constructor(private readonly client: PrismaClient) {}

  async reserve(tenantId: string, actorUserId: string, draft: LegacyMediaUploadDraft): Promise<ReserveOutcome> {
    try {
      return await withTenantRls(this.client, tenantId, async (tx) => {
        const existing = await tx.legacyMediaUpload.findFirst({ where: { tenant_id: tenantId, upload_id: draft.uploadId } });
        if (existing) return { row: toRow(existing), created: false };
        const created = await tx.legacyMediaUpload.create({
          data: {
            upload_id: draft.uploadId,
            tenant_id: tenantId,
            client_action_id: draft.clientActionId,
            import_batch_id: draft.importBatchId,
            storage_key: draft.storageKey,
            expected_size_bytes: BigInt(draft.expectedSizeBytes),
            expected_sha256: draft.expectedSha256,
            content_type: draft.contentType,
            status: "initiating",
            expires_at: draft.expiresAt,
            created_by: actorUserId,
            updated_by: actorUserId,
          },
        });
        return { row: toRow(created), created: true };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Corrida com outra reserva do mesmo envio, ou chave primária de outra organização: relê fora da transação
      // abortada. Invisível sob RLS = conflito.
      const winner = await this.find(tenantId, draft.uploadId);
      return winner ? { row: winner, created: false } : "conflict";
    }
  }

  find(tenantId: string, uploadId: string): Promise<LegacyMediaUploadRow | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const row = await tx.legacyMediaUpload.findFirst({ where: { tenant_id: tenantId, upload_id: uploadId } });
      return row ? toRow(row) : null;
    });
  }

  findMany(tenantId: string, uploadIds: readonly string[]): Promise<readonly LegacyMediaUploadRow[]> {
    if (uploadIds.length === 0) return Promise.resolve([]);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.legacyMediaUpload.findMany({ where: { tenant_id: tenantId, upload_id: { in: [...uploadIds] } } });
      return rows.map(toRow);
    });
  }

  attachStorageUpload(tenantId: string, uploadId: string, storageUploadId: string, actorUserId: string): Promise<LegacyMediaUploadRow | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const updated = await tx.legacyMediaUpload.updateMany({
        where: { tenant_id: tenantId, upload_id: uploadId, status: "initiating", storage_upload_id: null },
        data: { status: "uploading", storage_upload_id: storageUploadId, updated_by: actorUserId },
      });
      if (updated.count !== 1) return null;
      const row = await tx.legacyMediaUpload.findFirst({ where: { tenant_id: tenantId, upload_id: uploadId } });
      return row ? toRow(row) : null;
    });
  }

  recordParts(tenantId: string, uploadId: string, parts: readonly LegacyMediaUploadPart[], actorUserId: string): Promise<LegacyMediaUploadRow | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const updated = await tx.legacyMediaUpload.updateMany({
        where: { tenant_id: tenantId, upload_id: uploadId, status: "uploading" },
        data: { completed_parts: partsToJson(parts), updated_by: actorUserId },
      });
      if (updated.count !== 1) return null;
      const row = await tx.legacyMediaUpload.findFirst({ where: { tenant_id: tenantId, upload_id: uploadId } });
      return row ? toRow(row) : null;
    });
  }

  transition(input: Parameters<LegacyMediaUploadRepository["transition"]>[0]): Promise<LegacyMediaUploadRow | null> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const updated = await tx.legacyMediaUpload.updateMany({
        where: {
          tenant_id: input.tenantId,
          upload_id: input.uploadId,
          status: { in: [...input.from] },
          ...(input.expiredBy ? { expires_at: { lte: input.expiredBy } } : {}),
        },
        data: {
          status: input.to,
          updated_by: input.actorUserId,
          ...(input.parts ? { completed_parts: partsToJson(input.parts) } : {}),
          ...(input.completedAt ? { completed_at: input.completedAt } : {}),
        },
      });
      if (updated.count !== 1) return null;
      const row = await tx.legacyMediaUpload.findFirst({ where: { tenant_id: input.tenantId, upload_id: input.uploadId } });
      return row ? toRow(row) : null;
    });
  }

  listStale(tenantId: string, now: Date): Promise<readonly LegacyMediaUploadRow[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.legacyMediaUpload.findMany({
        where: { tenant_id: tenantId, status: { in: [...STALE_STATUSES] }, expires_at: { lte: now } },
        orderBy: { expires_at: "asc" },
        take: 500,
      });
      return rows.map(toRow);
    });
  }
}

/** Repositório em memória (modo memória e testes): mesmo contrato, organização sempre filtrada. */
export class InMemoryLegacyMediaUploadRepository implements LegacyMediaUploadRepository {
  private readonly rows = new Map<string, LegacyMediaUploadRow>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  async reserve(tenantId: string, _actorUserId: string, draft: LegacyMediaUploadDraft): Promise<ReserveOutcome> {
    const existing = this.rows.get(draft.uploadId);
    if (existing) return existing.tenantId === tenantId ? { row: existing, created: false } : "conflict";
    const at = this.now();
    const row: LegacyMediaUploadRow = {
      uploadId: draft.uploadId,
      tenantId,
      clientActionId: draft.clientActionId,
      importBatchId: draft.importBatchId,
      storageUploadId: null,
      storageKey: draft.storageKey,
      expectedSizeBytes: draft.expectedSizeBytes,
      expectedSha256: draft.expectedSha256,
      contentType: draft.contentType,
      status: "initiating",
      completedParts: [],
      expiresAt: draft.expiresAt,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    this.rows.set(row.uploadId, row);
    return { row, created: true };
  }

  async find(tenantId: string, uploadId: string): Promise<LegacyMediaUploadRow | null> {
    const row = this.rows.get(uploadId);
    return row && row.tenantId === tenantId ? row : null;
  }

  async findMany(tenantId: string, uploadIds: readonly string[]): Promise<readonly LegacyMediaUploadRow[]> {
    return uploadIds.flatMap((id) => {
      const row = this.rows.get(id);
      return row && row.tenantId === tenantId ? [row] : [];
    });
  }

  private update(tenantId: string, uploadId: string, guard: (row: LegacyMediaUploadRow) => boolean, patch: Partial<LegacyMediaUploadRow>) {
    const row = this.rows.get(uploadId);
    if (!row || row.tenantId !== tenantId || !guard(row)) return null;
    const next: LegacyMediaUploadRow = { ...row, ...patch, updatedAt: this.now() };
    this.rows.set(uploadId, next);
    return next;
  }

  async attachStorageUpload(tenantId: string, uploadId: string, storageUploadId: string): Promise<LegacyMediaUploadRow | null> {
    return this.update(tenantId, uploadId, (row) => row.status === "initiating" && row.storageUploadId === null, {
      status: "uploading",
      storageUploadId,
    });
  }

  async recordParts(tenantId: string, uploadId: string, parts: readonly LegacyMediaUploadPart[]): Promise<LegacyMediaUploadRow | null> {
    return this.update(tenantId, uploadId, (row) => row.status === "uploading", { completedParts: [...parts] });
  }

  async transition(input: Parameters<LegacyMediaUploadRepository["transition"]>[0]): Promise<LegacyMediaUploadRow | null> {
    return this.update(
      input.tenantId,
      input.uploadId,
      (row) => input.from.includes(row.status) && (!input.expiredBy || row.expiresAt.getTime() <= input.expiredBy.getTime()),
      {
        status: input.to,
        ...(input.parts ? { completedParts: input.parts.map((part) => ({ ...part, sizeBytes: null })) } : {}),
        ...(input.completedAt ? { completedAt: input.completedAt } : {}),
      },
    );
  }

  async listStale(tenantId: string, now: Date): Promise<readonly LegacyMediaUploadRow[]> {
    return [...this.rows.values()].filter(
      (row) => row.tenantId === tenantId && STALE_STATUSES.includes(row.status) && row.expiresAt.getTime() <= now.getTime(),
    );
  }

  /** Só para testes: quantas linhas existem (prova de que nada foi apagado). */
  countForTests(): number {
    return this.rows.size;
  }
}
