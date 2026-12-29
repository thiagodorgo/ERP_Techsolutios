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

import { createHash } from "node:crypto";

import { Prisma } from "@prisma/client";

import { groupStampItemsByType, stampRecordKey, type StampFamily, type StampOrigin, type StampRecordRef, type StampItemType } from "./financial-yard-stamp.types.js";

type Tx = Prisma.TransactionClient;

export type YardStampEvidenceContext = {
  readonly tx: Tx;
  readonly tenantId: string;
};

export type ManualFamilyMember = Pick<StampRecordRef, "type" | "recordId"> & {
  readonly yardId: string | null;
  readonly decided: boolean;
};

/** Aplicado ou preservado. Na fila, o estorno também consulta a decisão do original. */
export function companyDecision(
  tenantId: string, type: Prisma.Sql, recordId: Prisma.Sql, reversalOf?: Prisma.Sql,
): Prisma.Sql {
  const recordIds = reversalOf ? Prisma.join([recordId, reversalOf]) : recordId;
  return Prisma.sql`EXISTS (
    SELECT 1 FROM financial_yard_stamp_items stamp
    WHERE stamp.tenant_id = ${tenantId}::uuid AND stamp.type = ${type} AND stamp.record_id IN (${recordIds})
      AND stamp.proposed_yard_id IS NULL AND stamp.status IN ('applied', 'kept')
  )`;
}

/** Os mesmos vínculos da prova automática, percorridos nos dois sentidos a partir da seleção manual. */
export async function manualFamilyMembers(
  { tx, tenantId }: YardStampEvidenceContext,
  seeds: readonly StampRecordRef[],
): Promise<ReadonlyArray<readonly ManualFamilyMember[]>> {
  if (seeds.length === 0) return [];
  const ids = seeds.map((record) => record.recordId);
  const types: StampItemType[] = seeds.map((record) => record.type);
  const decided = companyDecision(tenantId, Prisma.sql`member.type`, Prisma.sql`member.id`);
  const rows = await tx.$queryRaw<Array<{ seed_index: number; members: ManualFamilyMember[] }>>`
    WITH RECURSIVE
    seeds AS (
      SELECT id, type, ordinality::int AS seed_index
      FROM unnest(${ids}::uuid[], ${types}::text[]) WITH ORDINALITY AS s(id, type, ordinality)
    ),
    live (type, id, yard_id) AS NOT MATERIALIZED (
      SELECT 'title'::text, id, yard_id FROM financial_titles WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL
      UNION ALL
      SELECT 'entry'::text, id, yard_id FROM financial_entries WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL
      UNION ALL
      SELECT 'cheque'::text, id, yard_id FROM cheques WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL
    ),
    links (left_type, left_id, right_type, right_id) AS NOT MATERIALIZED (
      SELECT 'title'::text, title_id, 'entry'::text, id FROM financial_entries
      WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND title_id IS NOT NULL AND reversal_of IS NULL
      UNION ALL
      SELECT 'title', title_id, 'cheque', id FROM cheques
      WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND title_id IS NOT NULL
      UNION ALL
      SELECT 'title', title_id, 'entry', entry_id FROM impound_manual_settlements
      WHERE tenant_id = ${tenantId}::uuid
      UNION ALL
      SELECT 'entry', reversal_of, 'entry', id FROM financial_entries
      WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND reversal_of IS NOT NULL
      UNION ALL
      SELECT 'cheque', id, 'entry', cleared_entry_id FROM cheques
      WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND cleared_entry_id IS NOT NULL
      UNION ALL
      SELECT 'cheque', id, 'entry', bounce_entry_id FROM cheques
      WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND bounce_entry_id IS NOT NULL
    ),
    members (seed_index, type, id, yard_id) AS (
      SELECT s.seed_index, live.type, live.id, live.yard_id
      FROM seeds s JOIN live ON live.type = s.type AND live.id = s.id
      UNION
      SELECT m.seed_index, live.type, live.id, live.yard_id
      FROM members m
      JOIN LATERAL (
        SELECT right_type AS type, right_id AS id FROM links WHERE left_type = m.type AND left_id = m.id
        UNION ALL
        SELECT left_type, left_id FROM links WHERE right_type = m.type AND right_id = m.id
      ) linked ON true
      JOIN live ON live.type = linked.type AND live.id = linked.id
    )
    SELECT seed_index,
           jsonb_agg(jsonb_build_object('type', member.type, 'recordId', member.id, 'yardId', member.yard_id,
             'decided', ${decided}) ORDER BY
             CASE member.type WHEN 'title' THEN 0 WHEN 'cheque' THEN 1 ELSE 2 END, member.id) AS members
    FROM members member GROUP BY seed_index
  `;
  const bySeed = new Map(rows.map((row) => [row.seed_index, row.members]));
  return seeds.map((_, index) => bySeed.get(index + 1) ?? []);
}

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
  readonly kind: "settlement" | "work_order_moved";
  /** A prova do balcão fecha (processo vigente, com pátio, criado antes do pagamento e sem mudança depois dele). */
  readonly proven: boolean;
  readonly title_id: string;
  readonly entry_id: string;
  readonly process_id: string;
  readonly account_id: string;
  readonly paid_at: Date;
  readonly process_yard_id: string | null;
  readonly process_created_at: Date;
  readonly title_amount_cents: bigint;
};

export type ManualSettlementEvidence = {
  readonly families: readonly StampFamily[];
  /** Registros (`tipo:id`) que o balcão recusou: a recusa é final no modo certo, nenhuma outra origem os traz de volta. */
  readonly refused: ReadonlySet<string>;
  /** Títulos de OS cujo processo mudou de pátio ou de vaga depois do fato que gerou o título. */
  readonly movedWorkOrderTitles: ReadonlySet<string>;
};

/** Recebimento do balcão: título e lançamento via impound_manual_settlements → processo → pátio. É a ÚNICA leitura
 *  dos eventos de custódia do módulo; por isso responde também quais títulos de OS nasceram antes de uma mudança. */
export async function manualSettlementFamilies({ tx, tenantId }: YardStampEvidenceContext): Promise<ManualSettlementEvidence> {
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
    ),
    moved_after_title AS (
      SELECT DISTINCT t.id AS title_id, p.id AS process_id
      FROM financial_titles t
      JOIN impound_processes p ON p.tenant_id = t.tenant_id AND p.service_order_id = t.work_order_id
      JOIN custody_events ce ON ce.tenant_id = p.tenant_id AND ce.process_id = p.id
      WHERE t.tenant_id = ${tenantId}::uuid AND t.yard_id IS NULL AND t.deleted_at IS NULL
        AND ce.type IN ('YARD_TRANSFER','SPOT_ASSIGNED')
        AND (ce.occurred_at >= LEAST(t.issue_date, t.created_at) OR ce.created_at >= LEAST(t.issue_date, t.created_at))
    )
    SELECT 'settlement'::text AS kind,
           (p.voided_at IS NULL
             AND p.yard_id IS NOT NULL
             AND p.created_at <= s.paid_at
             AND NOT EXISTS (SELECT 1 FROM moved_after_payment m WHERE m.process_id = p.id) -- patio mudou
           ) AS proven,
           s.title_id, s.entry_id, s.process_id, s.account_id, s.paid_at,
           p.yard_id AS process_yard_id, p.created_at AS process_created_at,
           (t.amount * 100)::bigint AS title_amount_cents
    FROM settlement s
    JOIN financial_titles t ON t.tenant_id = s.tenant_id AND t.id = s.title_id
    JOIN impound_processes p ON p.tenant_id = s.tenant_id AND p.id = s.process_id
    UNION ALL
    SELECT 'work_order_moved'::text, false, m.title_id, NULL::uuid, m.process_id, NULL::uuid,
           NULL::timestamptz, NULL::uuid, NULL::timestamptz, NULL::bigint
    FROM moved_after_title m
  `;

  const settlements = rows.filter((row) => row.kind === "settlement");
  const refused = new Set<string>();
  for (const row of settlements) {
    if (row.proven) continue;
    refused.add(stampRecordKey({ type: "title", recordId: row.title_id }));
    refused.add(stampRecordKey({ type: "entry", recordId: row.entry_id }));
  }
  const families: StampFamily[] = [];
  for (const row of settlements) if (row.proven) families.push(await manualSettlementFamily({ tx, tenantId }, row));
  return {
    families,
    refused,
    movedWorkOrderTitles: new Set(rows.filter((row) => row.kind === "work_order_moved").map((row) => row.title_id)),
  };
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
    amountCents: Number(row.title_amount_cents),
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

/** Título de OS: um só processo de custódia na OS, não anulado, com pátio, e nenhuma mudança de pátio depois do fato
 *  que gerou o título (`movedTitles`). A custódia vence a unidade. */
export async function workOrderTitleFamilies(
  { tx, tenantId }: YardStampEvidenceContext,
  movedTitles: ReadonlySet<string>,
): Promise<StampFamily[]> {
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

  const unmoved = rows.filter((row) => !movedTitles.has(row.title_id)); // patio do titulo mudou
  return unmoved.map((row) => ({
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
  readonly company_decided: boolean;
  /** O pátio que o registro já tem hoje. */
  readonly yard_id: string | null;
  readonly type: "title" | "entry" | "cheque";
  readonly title_id: string | null;
  readonly account_id: string | null;
  readonly amount_cents: number;
  readonly occurred_at: Date | null;
  readonly person_id: string | null;
};

/** Lançamentos e cheques de um título que já tem pátio (ou ganha neste lote): a família do título, inclusive o que
 *  já tem pátio, porque um membro com outro pátio tira a certeza da família (`closedFamilies`). A mesma leitura
 *  serve a `recordIds`: títulos, lançamentos e cheques pelo próprio id, para o retrato conferido no lote. */
export async function propagationByTitle(
  { tx, tenantId }: YardStampEvidenceContext,
  titleIds: readonly string[],
  recordIds: readonly string[] = [],
): Promise<PropagationRow[]> {
  if (titleIds.length === 0 && recordIds.length === 0) return [];
  const titles = [...titleIds];
  const records = [...recordIds];
  const decided = companyDecision(tenantId, Prisma.sql`candidate.type`, Prisma.sql`candidate.record_id`);
  const rows = await tx.$queryRaw<PropagationRow[]>`
    SELECT candidate.*, ${decided} AS company_decided FROM (
    SELECT e.id AS record_id, e.yard_id, 'entry'::text AS type, e.title_id, e.account_id,
           (e.amount::numeric * 100)::bigint AS amount_cents, e.occurred_at,
           t.party_id AS person_id
    FROM financial_entries e
    LEFT JOIN financial_titles t ON t.tenant_id = e.tenant_id AND t.id = e.title_id
    WHERE e.tenant_id = ${tenantId}::uuid AND e.deleted_at IS NULL
      AND ((e.reversal_of IS NULL AND e.title_id = ANY(${titles}::uuid[])) OR e.id = ANY(${records}::uuid[]))
    UNION ALL
    SELECT c.id AS record_id, c.yard_id, 'cheque'::text AS type, c.title_id, c.account_id,
           (c.amount::numeric * 100)::bigint AS amount_cents, c.created_at,
           t.party_id AS person_id
    FROM cheques c
    LEFT JOIN financial_titles t ON t.tenant_id = c.tenant_id AND t.id = c.title_id
    WHERE c.tenant_id = ${tenantId}::uuid AND c.deleted_at IS NULL
      AND (c.title_id = ANY(${titles}::uuid[]) OR c.id = ANY(${records}::uuid[]))
    UNION ALL
    SELECT t.id AS record_id, t.yard_id, 'title'::text AS type, t.id, t.account_id,
           (t.amount::numeric * 100)::bigint AS amount_cents, t.issue_date, t.party_id AS person_id
    FROM financial_titles t
    WHERE t.tenant_id = ${tenantId}::uuid AND t.deleted_at IS NULL AND t.id = ANY(${records}::uuid[])
    ) candidate ORDER BY candidate.record_id
  `;
  return rows;
}

/** Carrega somente os membros já escolhidos pela prova ou gravados no lote. */
export async function stampAmountProjection({ tx, tenantId }: YardStampEvidenceContext, items: readonly StampRecordRef[]) {
  const amounts = await stampAmountsInCents({ tx, tenantId }, items);
  return <T extends StampRecordRef>(item: T) => {
    const cents = amounts.get(stampRecordKey(item));
    return { ...item, amountCents: cents === undefined ? null : Number(cents) };
  };
}

/** A soma dos cartões conserva os centavos inteiros até a conversão para a resposta JSON. */
export async function stampAmountsInCents({ tx, tenantId }: YardStampEvidenceContext, items: readonly StampRecordRef[]) {
  const byType = groupStampItemsByType(items);
  const idsOf = (type: StampItemType) => [...new Set(byType.get(type)?.map((item) => item.recordId))];
  const rows = items.length === 0 ? [] : await tx.$queryRaw<Array<{
    type: StampItemType; record_id: string; amount_cents: bigint;
  }>>`
    SELECT 'title'::text AS type, id AS record_id, (amount * 100)::bigint AS amount_cents
    FROM financial_titles
    WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND id = ANY(${idsOf("title")}::uuid[])
    UNION ALL
    SELECT 'entry', id, (amount * 100)::bigint
    FROM financial_entries
    WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND id = ANY(${idsOf("entry")}::uuid[])
    UNION ALL
    SELECT 'cheque', id, (amount * 100)::bigint
    FROM cheques
    WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL AND id = ANY(${idsOf("cheque")}::uuid[])
  `;
  return new Map(rows.map((row) => [
    stampRecordKey({ type: row.type, recordId: row.record_id }), row.amount_cents,
  ]));
}

type RecordPicture = { readonly state: string; readonly yardId: string | null; readonly companyDecided: boolean; readonly links: string[] };

async function recordPictures(ctx: YardStampEvidenceContext, families: readonly StampFamily[]): Promise<Map<string, RecordPicture>> {
  const items = families.flatMap((family) => family.items);
  const ids = items.map((item) => item.recordId);
  const titleIds = (groupStampItemsByType(items).get("title") ?? []).map((item) => item.recordId);
  const rows = await propagationByTitle(ctx, [...new Set(titleIds)], [...new Set(ids)]);
  const pictures = new Map<string, RecordPicture>();
  for (const row of rows) {
    const key = stampRecordKey({ type: row.type, recordId: row.record_id });
    // Só o resumo: a prova do lote não guarda valor.
    pictures.set(key, {
      state: createHash("sha256").update(`${key}:${row.amount_cents}`).digest("hex"),
      yardId: row.yard_id, companyDecided: row.company_decided, links: [],
    });
  }
  // O cheque pode ser mais velho que o lote: o que prova a ligação é o par cheque e título, nunca a data do cheque.
  for (const row of rows) {
    if (row.type !== "cheque" || !row.title_id) continue;
    const link = [row.record_id, row.title_id, row.yard_id ?? ""].join(":");
    pictures.get(stampRecordKey({ type: "cheque", recordId: row.record_id }))?.links.push(link);
    pictures.get(stampRecordKey({ type: "title", recordId: row.title_id }))?.links.push(link);
  }
  return pictures;
}

function withPicture(item: StampRecordRef, picture: RecordPicture | undefined): StampRecordRef {
  return { ...item, state: picture?.state, links: picture?.links.join() };
}

/** O retrato de cada registro das famílias (existe? com que valor? com que cheques?): simular grava, aplicar e desfazer conferem. */
export async function withRecordStates(ctx: YardStampEvidenceContext, families: readonly StampFamily[]): Promise<StampFamily[]> {
  const pictures = await recordPictures(ctx, families);
  return families.map((family) => ({
    ...family,
    items: family.items.map((item) => withPicture(item, pictures.get(stampRecordKey(item)))),
  }));
}

/** Fecha as famílias do modo certo com o pátio que cada membro já tem: outro pátio leva a família inteira para a
 *  pessoa; o mesmo pátio não precisa ser gravado de novo e sai do lote. */
export async function closedFamilies(ctx: YardStampEvidenceContext, families: readonly StampFamily[]): Promise<StampFamily[]> {
  const pictures = await recordPictures(ctx, families);
  const yardOf = (item: StampRecordRef) => pictures.get(stampRecordKey(item))?.yardId ?? null;
  return families
    .filter((family) => family.items.every((item) =>
      !pictures.get(stampRecordKey(item))?.companyDecided && [null, family.yardId].includes(yardOf(item)))) // outro patio
    .map((family) => ({
      ...family,
      items: family.items
        .filter((item) => yardOf(item) === null)
        .map((item) => withPicture(item, pictures.get(stampRecordKey(item)))),
    }));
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
      AND e.deleted_at IS NULL AND e.reversal_of IS NOT NULL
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
      AND c.deleted_at IS NULL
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
