import type { Prisma } from "@prisma/client";

import { INVOICE_BASIS_SELECT, invoiceLineOf, toInvoiceBasisLine } from "../charging/charge.invoice-basis.js";
import type { ChargeKind } from "../charging/charge.types.js";
import { parseCanonicalAmountCents } from "./fiscal-document.repository.js";
import { classifyNfseLine } from "./nfse-situation.js";

export type NfseReleasePendingScope = {
  readonly tenantId: string;
  readonly yardIds: readonly string[];
  readonly processIds?: readonly string[];
};

type ReleaseCandidate = {
  readonly processId: string;
  readonly yardId: string;
  readonly status: string;
  readonly release: {
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly releasedAt: Date | null;
  } | null;
  readonly releaseEvent: { readonly releaseId?: unknown } | null;
  /** Encargos sem nenhum documento fiscal gravado. */
  readonly charges: readonly {
    readonly id: string;
    readonly kind: ChargeKind;
    readonly amountCents: bigint;
    readonly settled: boolean;
  }[];
};

type ReleaseReference = {
  readonly processId: string;
  readonly yardId: string;
  readonly releaseId: string;
};

export type NfseReleasePendingLine = ReleaseReference & {
  readonly releasedAt: Date;
  readonly chargeId: string;
  readonly amountCents: bigint;
  readonly situation: "to_issue";
};

export type NfseReleasePendingResult = {
  readonly pending: readonly NfseReleasePendingLine[];
  readonly inconclusive: readonly ReleaseReference[];
};

export function projectNfseReleasePending(
  candidates: readonly ReleaseCandidate[],
  now: Date,
): NfseReleasePendingResult {
  const pending: NfseReleasePendingLine[] = [];
  const inconclusive: ReleaseReference[] = [];

  for (const { processId, yardId, status, release, releaseEvent, charges } of candidates) {
    if (status !== "RELEASED" || release?.kind !== "STANDARD" || release.status !== "COMPLETED"
      || !release.releasedAt || !releaseEvent) continue;

    const reference = { processId, yardId, releaseId: release.id };
    if (releaseEvent.releaseId !== release.id) {
      inconclusive.push(reference);
      continue;
    }

    for (const { id: chargeId, kind, amountCents, settled } of charges) {
      const { situation } = classifyNfseLine({ kind, amountCents, settled, isCte: false, document: null }, now);
      if (situation === "to_issue") {
        pending.push({ ...reference, releasedAt: release.releasedAt, chargeId, amountCents, situation });
      }
    }
  }
  return { pending, inconclusive };
}

/** Recebe a transação do tenant e os pátios efetivos já resolvidos pelo chamador. */
export async function readNfseReleasePending(
  reader: { readonly impoundProcess: Pick<Prisma.TransactionClient["impoundProcess"], "findMany"> },
  scope: NfseReleasePendingScope,
  now: Date,
): Promise<NfseReleasePendingResult> {
  const { tenantId, yardIds, processIds } = scope;
  if (yardIds.length === 0 || processIds?.length === 0) return { pending: [], inconclusive: [] };

  const completedCommonRelease = {
    tenant_id: tenantId, kind: "STANDARD", status: "COMPLETED", released_at: { not: null },
  } satisfies Prisma.ImpoundReleaseWhereInput;

  const rows = await reader.impoundProcess.findMany({
    where: {
      tenant_id: tenantId,
      status: "RELEASED",
      yard_id: { in: [...yardIds] },
      ...(processIds && { id: { in: [...processIds] } }),
      releases: { some: completedCommonRelease },
    },
    orderBy: { id: "asc" },
    select: {
      id: true,
      yard_id: true,
      status: true,
      releases: {
        where: { tenant_id: tenantId },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: 1,
        select: {
          id: true, kind: true, status: true, released_at: true,
          authority_reversals: {
            where: { tenant_id: tenantId, decision: "REVOKED" },
            take: 1,
            select: { id: true },
          },
        },
      },
      events: {
        where: { tenant_id: tenantId, type: "RELEASE" },
        orderBy: { seq: "desc" },
        take: 1,
        select: { payload: true },
      },
      charges: {
        // O livro inteiro: o acréscimo se lê pelo encargo que ele corrige, mesmo que esse encargo já tenha nota.
        where: { tenant_id: tenantId },
        orderBy: { id: "asc" },
        select: {
          ...INVOICE_BASIS_SELECT,
          fiscal_documents: { where: { tenant_id: tenantId }, take: 1, select: { id: true } },
        },
      },
    },
  });

  const candidates = rows.flatMap((row) => {
    if (row.yard_id === null) return [];
    const release = row.releases[0];
    if (release?.authority_reversals.length) return [];
    const event = row.events[0];
    const payload = event?.payload;
    const releaseId = payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload.releaseId : undefined;
    const book = row.charges.map(toInvoiceBasisLine);
    return [{
      processId: row.id,
      yardId: row.yard_id,
      status: row.status,
      release: release ? { id: release.id, kind: release.kind, status: release.status, releasedAt: release.released_at } : null,
      releaseEvent: event ? { releaseId } : null,
      charges: row.charges.filter((charge) => charge.fiscal_documents.length === 0).map((charge) => {
        const { settledAt, totalAmount } = invoiceLineOf(toInvoiceBasisLine(charge), book);
        return { id: charge.id, kind: charge.kind as ChargeKind, amountCents: parseCanonicalAmountCents(totalAmount), settled: settledAt !== null };
      }),
    }];
  });
  return projectNfseReleasePending(candidates, now);
}
