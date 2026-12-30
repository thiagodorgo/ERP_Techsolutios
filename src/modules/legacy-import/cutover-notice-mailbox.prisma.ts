import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import {
  cutoverNoticeRejection,
  consumePendingCutoverNotices,
  receiveCutoverNotice,
  type CutoverNotice,
  type CutoverNoticeMailboxStore,
  type StoredCutoverNotice,
} from "./cutover-notice-mailbox.js";
import { readCutoverPolicy } from "./cutover-write-gate.js";

function readMode(tx: Prisma.TransactionClient, tenantId: string, lock: "shared" | "exclusive") {
  return readCutoverPolicy(tx, tenantId, lock).then((state) => {
    if (!state) return undefined;
    const { operational_mode: mode, phase } = state;
    switch (mode) {
      case "PRE_FREEZE":
      case "PREPARING":
      case "FROZEN_FOR_LOAD":
        return phase === "BEFORE_OPEN" ? mode : "inconsistent";
      case "OPEN":
        return phase === "AFTER_OPEN" ? mode : "inconsistent";
      default:
        return mode;
    }
  });
}

type NoticeRow = {
  readonly id: string;
  readonly tenant_id: string;
  readonly origin: string;
  readonly external_id: string;
  readonly kind: string;
  readonly envelope_ref: string;
  readonly received_at: Date;
  readonly consumed_at: Date | null;
};

function rowToNotice(row: NoticeRow): StoredCutoverNotice {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    origin: row.origin,
    externalId: row.external_id,
    kind: row.kind as StoredCutoverNotice["kind"],
    envelopeRef: row.envelope_ref,
    receivedAt: row.received_at,
  };
}

function noticeStore(tx: Prisma.TransactionClient): CutoverNoticeMailboxStore {
  return {
    readMode: (tenantId, lock) => readMode(tx, tenantId, lock),
    async find(tenantId, origin, externalId) {
      const [row] = await tx.$queryRaw<NoticeRow[]>`
        SELECT id, tenant_id, origin, external_id, kind, envelope_ref, received_at, consumed_at
        FROM public.legacy_cutover_notices
        WHERE tenant_id = ${tenantId}::uuid AND origin = ${origin} AND external_id = ${externalId}
      `;
      return row ? rowToNotice(row) : undefined;
    },
    async insert(notice: CutoverNotice) {
      const id = randomUUID();
      // A unicidade (tenant_id, origin, external_id) segura a corrida; o
      // chamador já validou e consultou antes (ACK durável precede efeito).
      const inserted = await tx.$executeRaw`
        INSERT INTO public.legacy_cutover_notices
          (tenant_id, id, origin, external_id, kind, envelope_ref, received_at)
        VALUES (${notice.tenantId}::uuid, ${id}::uuid, ${notice.origin}, ${notice.externalId},
                ${notice.kind}, ${notice.envelopeRef}, ${notice.receivedAt})
        ON CONFLICT (tenant_id, origin, external_id) DO NOTHING
      `;
      const stored = await this.find(notice.tenantId, notice.origin, notice.externalId);
      if (!stored) throw new Error("cutover_notice_persist_failed");
      return { kind: inserted === 1 ? "stored" : "duplicate", notice: stored };
    },
    async listPending(tenantId) {
      const rows = await tx.$queryRaw<NoticeRow[]>`
        SELECT id, tenant_id, origin, external_id, kind, envelope_ref, received_at, consumed_at
        FROM public.legacy_cutover_notices
        WHERE tenant_id = ${tenantId}::uuid AND consumed_at IS NULL
        ORDER BY received_at ASC, id ASC
      `;
      return rows.map(rowToNotice);
    },
    async markConsumed(tenantId, ids) {
      if (ids.length === 0) return [];
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE public.legacy_cutover_notices
        SET consumed_at = COALESCE(consumed_at, clock_timestamp())
        WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${ids}::uuid[]) AND consumed_at IS NULL
        RETURNING id
      `;
      return rows.map((row) => row.id);
    },
  };
}

export function receivePrismaCutoverNotice(
  tx: Prisma.TransactionClient, notice: Omit<CutoverNotice, "receivedAt">, now: Date,
) {
  return receiveCutoverNotice(noticeStore(tx), notice, now);
}

export function createPrismaCutoverNoticeMailbox(client: PrismaClient) {
  return {
    async receive(notice: Omit<CutoverNotice, "receivedAt">, now: Date) {
      const reason = cutoverNoticeRejection(notice);
      if (reason) return { status: "rejected" as const, reason };
      return withTenantRls(client, notice.tenantId, (tx) =>
        receivePrismaCutoverNotice(tx, notice, now),
      { isolationLevel: "ReadCommitted" });
    },
    /** Aplique apenas efeitos internos usando o executor recebido. */
    async consume(
      tenantId: string,
      apply: (tx: Prisma.TransactionClient, notice: StoredCutoverNotice) => Promise<void>,
      accepts?: (notice: StoredCutoverNotice) => boolean,
    ) {
      return withTenantRls(client, tenantId, (tx) =>
        consumePendingCutoverNotices(noticeStore(tx), tenantId, (notice) => apply(tx, notice), accepts),
      { isolationLevel: "ReadCommitted" });
    },
  };
}
