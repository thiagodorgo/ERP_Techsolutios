// B-LEG-M02-15b-fix (PR-1, R6/E5) — reconciliador das peças `pending_ingestion` com chave e hash já reservados.
// A reserva é confirmada ANTES do objeto existir (fase A do importador); se o processo morrer entre a reserva e a
// marcação `stored`, esta rotina completa o ciclo SEM reescrever o objeto: lê o objeto da chave de identidade,
// confere hash e tamanho contra a linha e só então marca `stored` (transação curta, mesma linha por origem).
// Fail-closed: objeto ausente, hash diferente ou tamanho diferente NÃO marcam `stored`; ficam no relatório.
// Linhas pendentes sem hash (reservas da 15a) são ignoradas: não há o que conferir.

import { createHash } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import {
  HistoricalAttachmentStoredConflictError,
  markPieceStoredOnTx,
  type HistoricalAttachmentPieceRole,
} from "../../legacy-archive/historical-attachment-origin.js";
import { type LegacyPieceObjectStore } from "./legacy-media-object-store.js";
import { type LegacyMediaVariant } from "./legacy-media-object-key.js";

export type PendingObjectReconcileOutcome = "stored" | "replayed" | "object_absent" | "object_diverges" | "skipped";

export type PendingObjectReconcileReport = {
  readonly examined: number;
  readonly stored: number;
  readonly replayed: number;
  readonly objectAbsent: number;
  readonly objectDiverges: number;
  readonly skipped: number;
  readonly items: ReadonlyArray<{ readonly id: string; readonly outcome: PendingObjectReconcileOutcome }>;
};

type PendingRow = {
  readonly id: string;
  readonly source_system: string;
  readonly source_table: string;
  readonly source_key: string;
  readonly source_column: string;
  readonly piece_role: string;
  /** B-LEG-M14-01C F3: `null` = linha legada; senão valor fechado em `LEGACY_MEDIA_VARIANTS` (validado na escrita). */
  readonly variant: string | null;
  readonly kind: string;
  readonly storage_key: string;
  readonly checksum_sha256: string;
  readonly size_bytes: bigint;
  readonly content_type: string | null;
  readonly manifest_ref: string | null;
  readonly import_batch_id: string | null;
};

export async function reconcilePendingLegacyObjects(
  client: PrismaClient,
  tenantId: string,
  store: Pick<LegacyPieceObjectStore, "readObject">,
  options: {
    readonly olderThanMs: number;
    readonly limit: number;
    /** Provedor do `store` informado: a reserva não grava o provedor, quem armazena é o `store`. */
    readonly storageProvider: "local" | "s3";
    readonly now?: Date;
  },
): Promise<PendingObjectReconcileReport> {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - options.olderThanMs);
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit)));

  const rows: PendingRow[] = await withTenantRls(client, tenantId, (tx: Prisma.TransactionClient) =>
    tx.historicalAttachment.findMany({
      where: {
        tenant_id: tenantId,
        status: "pending_ingestion",
        storage_key: { not: null },
        checksum_sha256: { not: null },
        size_bytes: { not: null },
        updated_at: { lte: cutoff },
      },
      orderBy: { id: "asc" },
      take: limit,
      select: {
        id: true,
        source_system: true,
        source_table: true,
        source_key: true,
        source_column: true,
        piece_role: true,
        variant: true,
        kind: true,
        storage_key: true,
        checksum_sha256: true,
        size_bytes: true,
        content_type: true,
        manifest_ref: true,
        import_batch_id: true,
      },
    }) as unknown as Promise<PendingRow[]>,
  );

  const items: Array<{ id: string; outcome: PendingObjectReconcileOutcome }> = [];
  for (const row of rows) {
    // Fora de transação: leitura do objeto e conferência de bytes.
    const bytes = await store.readObject({ tenantId, objectKey: row.storage_key });
    if (bytes === null) {
      items.push({ id: row.id, outcome: "object_absent" });
      continue;
    }
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (sha !== row.checksum_sha256 || BigInt(bytes.length) !== row.size_bytes) {
      items.push({ id: row.id, outcome: "object_diverges" });
      continue;
    }
    try {
      const result = await withTenantRls(client, tenantId, (tx: Prisma.TransactionClient) =>
        markPieceStoredOnTx(tx, {
          tenantId,
          origin: {
            tenantId,
            sourceSystem: row.source_system,
            sourceTable: row.source_table,
            sourceKey: row.source_key,
            sourceColumn: row.source_column,
            pieceRole: row.piece_role as HistoricalAttachmentPieceRole,
            variant: row.variant as LegacyMediaVariant | null,
          },
          objectKey: row.storage_key,
          checksumSha256: row.checksum_sha256,
          sizeBytes: Number(row.size_bytes),
          contentType: row.content_type ?? "application/octet-stream",
          storageProvider: options.storageProvider,
          kind: row.kind,
          integrityVerifiedAt: now,
          contentCheckApprovedAt: now,
          manifestRef: row.manifest_ref,
          importBatchId: row.import_batch_id,
        }),
      );
      items.push({ id: row.id, outcome: result });
    } catch (error) {
      if (error instanceof HistoricalAttachmentStoredConflictError) {
        items.push({ id: row.id, outcome: "object_diverges" });
        continue;
      }
      throw error;
    }
  }

  const count = (outcome: PendingObjectReconcileOutcome) => items.filter((item) => item.outcome === outcome).length;
  return {
    examined: rows.length,
    stored: count("stored"),
    replayed: count("replayed"),
    objectAbsent: count("object_absent"),
    objectDiverges: count("object_diverges"),
    skipped: count("skipped"),
    items,
  };
}
