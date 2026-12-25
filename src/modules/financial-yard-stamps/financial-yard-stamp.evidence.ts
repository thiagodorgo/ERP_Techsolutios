// B-SEG-FINANCEIRO-CARIMBO (F1) — a PROVA: uma consulta por origem, que devolve registro, pátio e prova.
// A MESMA função roda ao SIMULAR e ao APLICAR (dentro da transação): simular não muda nada; aplicar re-prova
// cada família sob trava. Junta por `tenant_id` em toda tabela. A prova carrega SÓ ids — nunca valor, nome,
// placa ou texto livre.
//
// Origens (§2 do plano):
//   manual_settlement  — recebimento do balcão (impound_manual_settlements → título e lançamento → processo → pátio)
//   work_order_title   — título de OS (um só processo de custódia na OS, não anulado, com pátio)
//   title_propagation  — lançamento/cheque de título que já tem pátio (ou ganha neste lote)
//   reversal           — estorno (reversal_of → lançamento original)
//   cheque_settlement  — compensação e devolução de cheque (cheques.cleared_entry_id / bounce_entry_id → cheque)

import { Prisma } from "@prisma/client";

import type { StampFamily, StampOrigin, StampRecordRef } from "./financial-yard-stamp.types.js";

type Tx = Prisma.TransactionClient;

export type YardStampEvidenceContext = {
  readonly tx: Tx;
  readonly tenantId: string;
};

/** Os pátios que hoje servem a uma conta (vínculo N:N + a conta de recebimento cadastrada no pátio). */
export async function yardsOfAccount(tx: Tx, tenantId: string, accountId: string): Promise<readonly string[]> {
  const rows = await tx.$queryRaw<Array<{ yard_id: string }>>`
    SELECT yard_id FROM financial_account_yards WHERE tenant_id = ${tenantId}::uuid AND account_id = ${accountId}::uuid
    UNION
    SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND financial_account_id = ${accountId}::uuid
    ORDER BY 1
  `;
  return rows.map((row) => row.yard_id);
}

type ManualSettlementRow = {
  readonly title_id: string;
  readonly entry_id: string;
  readonly process_id: string;
  readonly account_id: string;
  readonly paid_at: Date;
  readonly process_yard_id: string | null;
  readonly process_created_at: Date;
};

/** Recebimento do balcão: título e lançamento via impound_manual_settlements → processo → pátio. */
export async function manualSettlementFamilies({ tx, tenantId }: YardStampEvidenceContext): Promise<StampFamily[]> {
  const rows = await tx.$queryRaw<ManualSettlementRow[]>`
    WITH settlement AS (
      SELECT ms.tenant_id, ms.title_id, ms.entry_id, ms.account_id, ms.paid_at, ms.process_id
      FROM impound_manual_settlements ms
      WHERE ms.tenant_id = ${tenantId}::uuid
        AND (SELECT yard_id FROM financial_titles t WHERE t.tenant_id = ms.tenant_id AND t.id = ms.title_id) IS NULL
    ),
    moved_after_payment AS (
      SELECT ce.process_id
      FROM custody_events ce
      JOIN settlement s ON s.tenant_id = ce.tenant_id AND s.process_id = ce.process_id
      WHERE ce.type IN ('YARD_TRANSFER','SPOT_ASSIGNED')
        AND (ce.occurred_at >= s.paid_at OR ce.created_at >= s.paid_at)
    )
    SELECT s.title_id, s.entry_id, s.process_id, s.account_id, s.paid_at,
           p.yard_id AS process_yard_id, p.created_at AS process_created_at
    FROM settlement s
    JOIN impound_processes p ON p.tenant_id = s.tenant_id AND p.id = s.process_id
    WHERE p.voided_at IS NULL
      AND p.yard_id IS NOT NULL
      AND p.created_at <= s.paid_at
      AND NOT EXISTS (SELECT 1 FROM moved_after_payment m WHERE m.process_id = p.id) -- patio mudou
  `;

  return Promise.all(rows.map((row) => manualSettlementFamily({ tx, tenantId }, row)));
}

async function manualSettlementFamily({ tx, tenantId }: YardStampEvidenceContext, row: ManualSettlementRow): Promise<StampFamily> {
  const yardId = row.process_yard_id;
  const items: StampRecordRef[] = [
    { type: "title", recordId: row.title_id },
    { type: "entry", recordId: row.entry_id },
  ];
  const proof = { processId: row.process_id, settlementEntryId: row.entry_id };
  const accountId = row.account_id;
  const occurredAt = row.paid_at.toISOString();
  const base = {
    familyId: row.title_id,
    origin: "manual_settlement" as StampOrigin,
    proof,
    items,
    amountCents: 0,
    personId: null,
    accountId,
    occurredAt,
  };
  // "account_not_linked" é a saída do §3.2: o pátio continua PROVADO pela custódia, mas a conta hoje não serve
  // a ele — a família vai para "Para decidir / Conta antiga" com o pátio à vista e a conta antiga indicada.
  const undecided = (reason: string): StampFamily =>
    ({ ...base, yardId: reason === "account_not_linked" ? yardId : null, unlinkedAccountId: reason === "account_not_linked" ? accountId : null, certain: false, reason });

  if (!yardId) return undecided("process_without_yard");
  const accountYards = await yardsOfAccount(tx, tenantId, accountId);
  if (!accountYards.includes(yardId)) return undecided("account_not_linked"); // conta serve

  return { ...base, yardId, unlinkedAccountId: null, certain: true, reason: null };
}

type WorkOrderTitleRow = {
  readonly title_id: string;
  readonly process_id: string;
  readonly yard_id: string;
  readonly person_id: string | null;
  readonly account_id: string | null;
  readonly amount_cents: number;
  readonly occurred_at: Date | null;
};

/** Título de OS: um só processo de custódia na OS, não anulado, com pátio. A custódia vence a unidade. */
export async function workOrderTitleFamilies({ tx, tenantId }: YardStampEvidenceContext): Promise<StampFamily[]> {
  const rows = await tx.$queryRaw<WorkOrderTitleRow[]>`
    WITH custody AS (
      SELECT p.id, p.tenant_id, p.service_order_id, p.yard_id
      FROM impound_processes p
      WHERE p.tenant_id = ${tenantId}::uuid
        AND p.voided_at IS NULL
        AND p.yard_id IS NOT NULL
        AND p.service_order_id IS NOT NULL
    )
    SELECT t.id AS title_id,
           MIN(p.id::text)::uuid AS process_id,
           MIN(p.yard_id::text)::uuid AS yard_id,
           t.party_id AS person_id,
           t.account_id,
           (t.amount::numeric * 100)::bigint AS amount_cents,
           t.issue_date AS occurred_at
    FROM financial_titles t
    JOIN custody p ON p.tenant_id = t.tenant_id AND p.service_order_id = t.work_order_id
    WHERE t.tenant_id = ${tenantId}::uuid
      AND t.deleted_at IS NULL
      AND t.yard_id IS NULL
      AND t.work_order_id IS NOT NULL
    GROUP BY t.id, t.party_id, t.account_id, t.amount, t.issue_date
    HAVING COUNT(DISTINCT p.id) = 1 -- um processo so
  `;

  return rows.map((row) => ({
    familyId: row.title_id,
    yardId: row.yard_id,
    unlinkedAccountId: null,
    origin: "work_order_title" as StampOrigin,
    proof: { processId: row.process_id },
    items: [{ type: "title" as const, recordId: row.title_id }],
    certain: true,
    reason: null,
    amountCents: Number(row.amount_cents),
    personId: row.person_id,
    accountId: row.account_id,
    occurredAt: row.occurred_at ? row.occurred_at.toISOString() : null,
  }));
}

type PropagationRow = {
  readonly record_id: string;
  readonly type: "entry" | "cheque";
  readonly title_id: string;
  readonly account_id: string | null;
  readonly amount_cents: number;
  readonly occurred_at: Date | null;
  readonly person_id: string | null;
};

/** Lançamentos e cheques de um título que já tem pátio (ou ganha neste lote): a família do título. */
export async function propagationByTitle({ tx, tenantId }: YardStampEvidenceContext, titleIds: readonly string[]): Promise<PropagationRow[]> {
  if (titleIds.length === 0) return [];
  const ids = titleIds.map((id) => id.toLowerCase());
  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const rows = await tx.$queryRaw<PropagationRow[]>`
    SELECT e.id AS record_id, 'entry'::text AS type, e.title_id, e.account_id,
           (e.amount::numeric * 100)::bigint AS amount_cents, e.occurred_at,
           t.party_id AS person_id
    FROM financial_entries e
    JOIN financial_titles t ON t.tenant_id = e.tenant_id AND t.id = e.title_id
    WHERE e.tenant_id = ${tenantId}::uuid
      AND e.deleted_at IS NULL AND e.yard_id IS NULL AND e.reversal_of IS NULL
      AND e.title_id IN (${idList})
    UNION ALL
    SELECT c.id AS record_id, 'cheque'::text AS type, c.title_id, c.account_id,
           (c.amount::numeric * 100)::bigint AS amount_cents, c.created_at,
           t.party_id AS person_id
    FROM cheques c
    JOIN financial_titles t ON t.tenant_id = c.tenant_id AND t.id = c.title_id
    WHERE c.tenant_id = ${tenantId}::uuid
      AND c.deleted_at IS NULL AND c.yard_id IS NULL
      AND c.title_id IN (${idList})
    ORDER BY record_id
  `;
  return rows;
}

type ReversalRow = {
  readonly entry_id: string;
  readonly original_entry_id: string;
  readonly account_id: string;
  readonly amount_cents: number;
  readonly occurred_at: Date | null;
  readonly person_id: string | null;
};

/** Estorno: reversal_of → lançamento original (que tem de ter pátio certo). */
export async function reversalFamilies(
  { tx, tenantId }: YardStampEvidenceContext,
  resolvedEntries: ReadonlyMap<string, { readonly yardId: string; readonly familyId: string }>,
): Promise<StampFamily[]> {
  const rows = await tx.$queryRaw<ReversalRow[]>`
    SELECT e.id AS entry_id, e.reversal_of AS original_entry_id, e.account_id,
           (e.amount::numeric * 100)::bigint AS amount_cents, e.occurred_at,
           t.party_id AS person_id
    FROM financial_entries e
    LEFT JOIN financial_titles t ON t.tenant_id = e.tenant_id AND t.id = e.title_id
    WHERE e.tenant_id = ${tenantId}::uuid
      AND e.deleted_at IS NULL AND e.yard_id IS NULL AND e.reversal_of IS NOT NULL
  `;
  return rows.map((row) => {
    const original = resolvedEntries.get(row.original_entry_id);
    const base = {
      origin: "reversal" as StampOrigin,
      proof: { reversalEntryId: row.entry_id, originalEntryId: row.original_entry_id },
      items: [{ type: "entry" as const, recordId: row.entry_id }],
      amountCents: Number(row.amount_cents),
      personId: row.person_id,
      accountId: row.account_id,
      occurredAt: row.occurred_at ? row.occurred_at.toISOString() : null,
    };
    if (!original) {
      return { ...base, familyId: row.original_entry_id, yardId: null, unlinkedAccountId: null, certain: false, reason: "original_undecided" } satisfies StampFamily;
    }
    return { ...base, familyId: original.familyId, yardId: original.yardId, unlinkedAccountId: null, certain: true, reason: null } satisfies StampFamily;
  });
}

type ChequeSettlementRow = {
  readonly cheque_id: string;
  readonly title_id: string | null;
  readonly cleared_entry_id: string | null;
  readonly bounce_entry_id: string | null;
  readonly account_id: string;
  readonly amount_cents: number;
  readonly created_at: Date | null;
  readonly person_id: string | null;
};

/** Compensação e devolução de cheque: cleared_entry_id e bounce_entry_id → o cheque. */
export async function chequeSettlementFamilies(
  { tx, tenantId }: YardStampEvidenceContext,
  resolvedCheques: ReadonlyMap<string, { readonly yardId: string; readonly familyId: string }>,
): Promise<StampFamily[]> {
  const rows = await tx.$queryRaw<ChequeSettlementRow[]>`
    SELECT c.id AS cheque_id, c.title_id, c.cleared_entry_id, c.bounce_entry_id,
           c.account_id, (c.amount::numeric * 100)::bigint AS amount_cents, c.created_at,
           t.party_id AS person_id
    FROM cheques c
    LEFT JOIN financial_titles t ON t.tenant_id = c.tenant_id AND t.id = c.title_id
    WHERE c.tenant_id = ${tenantId}::uuid
      AND c.deleted_at IS NULL AND c.yard_id IS NULL
      AND (c.cleared_entry_id IS NOT NULL OR c.bounce_entry_id IS NOT NULL)
  `;
  return rows.map((cheque) => {
    const resolved = resolvedCheques.get(cheque.cheque_id);
    const base = {
      origin: "cheque_settlement" as StampOrigin,
      proof: {
        chequeId: cheque.cheque_id,
        ...(cheque.cleared_entry_id ? { clearedEntryId: cheque.cleared_entry_id } : {}),
        ...(cheque.bounce_entry_id ? { bounceEntryId: cheque.bounce_entry_id } : {}),
      },
      items: [
        ...chequeEntries(cheque), // compensacao e devolucao
        ...(cheque.title_id ? [] : [{ type: "cheque" as const, recordId: cheque.cheque_id }]),
      ],
      amountCents: Number(cheque.amount_cents),
      personId: cheque.person_id,
      accountId: cheque.account_id,
      occurredAt: cheque.created_at ? cheque.created_at.toISOString() : null,
    };
    if (!resolved) {
      return { ...base, familyId: cheque.cheque_id, yardId: null, unlinkedAccountId: null, certain: false, reason: "cheque_undecided" } satisfies StampFamily;
    }
    return { ...base, familyId: resolved.familyId, yardId: resolved.yardId, unlinkedAccountId: null, certain: true, reason: null } satisfies StampFamily;
  });
}

function chequeEntries(cheque: ChequeSettlementRow): StampRecordRef[] {
  return [
    ...(cheque.cleared_entry_id ? [{ type: "entry" as const, recordId: cheque.cleared_entry_id }] : []),
    ...(cheque.bounce_entry_id ? [{ type: "entry" as const, recordId: cheque.bounce_entry_id }] : []),
  ];
}