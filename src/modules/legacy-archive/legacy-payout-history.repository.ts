import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { m03AmountInCentsSql } from "../legacy-import/m03-cents-origin.js";
import type {
  LegacyPayoutCandidate,
  LegacyPayoutCursor,
  LegacyPayoutFilter,
  LegacyPayoutHistoryReader,
  LegacyPayoutPage,
  LegacyPayoutPartRow,
  LegacyPayoutScopeRestriction,
} from "./legacy-payout-history.types.js";

// B-LEG-M05-04a — cada linha antiga do repasse está em dois registros do arquivo: as colunas gerais e as de dinheiro. O
// que as une é a chave primária da mesma linha de origem (`cc_id`), gravada no mapa da carga. O pátio vem do vínculo
// exato do arquivo e o processo, do mapa do veículo. Sem prova única, a dimensão fica vazia: nada é deduzido.
// A união é feita no banco porque são dezenas de milhares de linhas e só a página pedida precisa sair com valores.

/** Único recorte das leituras do arquivo: a organização da sessão, sem as linhas de teste. */
function historicalRowsOf(alias: "core" | "money", tenantId: string): Prisma.Sql {
  const row = Prisma.raw(`"${alias}"`);
  return Prisma.sql`${row}."tenant_id" = ${tenantId}::uuid AND ${row}."record_class" <> 'test'`;
}

function payoutParts(tenantId: string): Prisma.Sql {
  const moneyRows = Prisma.sql`
    FROM "legacy_record_maps" map
    JOIN "historical_records" "money" ON ${historicalRowsOf("money", tenantId)} AND "money"."id" = map."target_id"
      AND "money"."source_table" = map."source_table"`;
  const sameOrigin = Prisma.sql`
    map."tenant_id" = ${tenantId}::uuid AND map."source_system" = "core"."source_system" AND map."source_table" = 'm04fin__conta_corrente'
      AND map."target_model" = 'HistoricalRecord' AND map."source_key" = "core"."payload" ->> 'cc_id'`;
  return Prisma.sql`
    SELECT "core"."id"::text AS "id", "core"."branch_id"::text AS "branch_id", yard."id" AS "yard_id", process."id" AS "process_id",
           "core"."source_system" || ':' || COALESCE('t:' || NULLIF(btrim("core"."payload" ->> 'cc_idtransaction'), ''), 'r:' || "core"."id"::text) AS "group_key",
           btrim("core"."payload" ->> 'cc_status_nome') AS "status",
           COALESCE(substring(finance."payload" ->> 'cc_pagto' FROM '[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}'),
             substring(finance."payload" ->> 'cc_emissao' FROM '[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}')) AS "date",
           COALESCE(finance."payload", '{}'::jsonb) || "core"."payload" AS "payload",
           ${m03AmountInCentsSql("core", "conta_corrente")} AS "balance_in_cents"
    FROM "historical_records" "core"
    LEFT JOIN LATERAL (
      SELECT (array_agg("money"."payload"))[1] AS "payload" ${moneyRows} WHERE ${sameOrigin} HAVING count(DISTINCT "money"."payload") = 1
    ) finance ON true
    LEFT JOIN LATERAL (
      SELECT min(link."target_entity_id"::text) AS "id" ${moneyRows}
      JOIN "historical_links" link ON link."tenant_id" = ${tenantId}::uuid AND link."historical_record_id" = "money"."id"
        AND link."target_entity_type" = 'Yard' AND link."relation" = 'record_yard' AND link."match_confidence" = 'exact'
      WHERE ${sameOrigin} HAVING count(DISTINCT link."target_entity_id") = 1
    ) yard ON true
    LEFT JOIN LATERAL (
      SELECT min(vehicle."target_id"::text) AS "id" FROM "legacy_record_maps" vehicle
      WHERE vehicle."tenant_id" = ${tenantId}::uuid AND vehicle."source_system" = "core"."source_system" AND vehicle."source_table" = 'veiculos'
        AND vehicle."target_model" = 'ImpoundProcess' AND vehicle."source_key" = "core"."payload" ->> 'cc_docto'
      HAVING count(DISTINCT vehicle."target_id") = 1
    ) process ON true
    WHERE ${historicalRowsOf("core", tenantId)} AND "core"."source_table" = 'conta_corrente'`;
}

/** Um grupo por cobrança. Dimensão com valores diferentes entre as linhas não vale para nenhuma. */
function payoutGroups(tenantId: string, only: Prisma.Sql = Prisma.empty): Prisma.Sql {
  const agreed = (column: string) => {
    const value = Prisma.raw(`part."${column}"`);
    // count(DISTINCT) ignora NULL: uma linha sem pátio não pode herdar o pátio da outra (a dimensão só vale
    // quando todas as linhas trazem o MESMO valor — inclusivo o caso de todas vazias, que também não promove).
    return Prisma.sql`CASE WHEN count(${value}) = count(*) AND count(DISTINCT ${value}) = 1 THEN min(${value}) END`;
  };
  return Prisma.sql`
    SELECT part."group_key", min(part."id") AS "id", ${agreed("branch_id")} AS "branch_id", ${agreed("yard_id")} AS "yard_id",
           ${agreed("process_id")} AS "process_id", max(part."date") AS "date", array_agg(lower(part."status")) AS "statuses"
    FROM (${payoutParts(tenantId)}) part ${only}
    GROUP BY part."group_key"`;
}

type CandidateRow = { group_key: string; id: string; branch_id: string | null; yard_id: string | null; process_id: string | null; date: string | null };

function mapCandidate(row: CandidateRow): LegacyPayoutCandidate {
  return { groupKey: row.group_key, id: row.id, branchId: row.branch_id, yardId: row.yard_id, processId: row.process_id, date: row.date };
}

/** O recorte de pátio/filial vira predicado: sem organização inteira, só entram os IDs do próprio alcance. */
function scopeWhere(scope: LegacyPayoutScopeRestriction): Prisma.Sql {
  if (scope.organizationWide) return Prisma.empty;
  // `yard_id`/`branch_id` saem de `::text`/`min(::text)` no agrupamento: coluna TEXT. Comparar com `::uuid[]`
  // estoura `operator does not exist: text = uuid` no Postgres. A lista também é TEXT, normalizada em minúsculas.
  const yardIds = [...scope.yardIds].map((id) => id.toLowerCase());
  const branchIds = [...scope.branchIds].map((id) => id.toLowerCase());
  if (yardIds.length === 0 && branchIds.length === 0) return Prisma.sql`AND FALSE`;
  if (yardIds.length === 0) return Prisma.sql`AND "branch_id" = ANY(${branchIds}::text[])`;
  if (branchIds.length === 0) return Prisma.sql`AND "yard_id" = ANY(${yardIds}::text[])`;
  return Prisma.sql`AND ("yard_id" = ANY(${yardIds}::text[]) OR "branch_id" = ANY(${branchIds}::text[]))`;
}

/** Predicado do filtro comum (processo/intervalo/situação), aplicado sobre as colunas já agrupadas. */
function filterWhere(filter: LegacyPayoutFilter): Prisma.Sql {
  return Prisma.sql`
    ${filter.processId ? Prisma.sql`AND "process_id" = ${filter.processId}` : Prisma.empty}
    ${filter.from ? Prisma.sql`AND "date" >= ${filter.from}` : Prisma.empty}
    ${filter.to ? Prisma.sql`AND "date" <= ${filter.to}` : Prisma.empty}
    ${filter.status ? Prisma.sql`AND lower(${filter.status}::text) = ANY("statuses")` : Prisma.empty}`;
}

/**
 * Mesma ordem do `ORDER BY` (data mais nova primeiro, sem data no fim, id desempata) como predicado keyset:
 * só o que vem DEPOIS do cursor entra na página. `comesAfter` de `legacy-payout-history.service.ts` é o espelho.
 */
function afterCursor(cursor: LegacyPayoutCursor | undefined): Prisma.Sql {
  if (!cursor) return Prisma.empty;
  // Cursor com data nula cai na cauda NULLS LAST, onde a ordem é só o id: continuar por id, nunca devolver vazio.
  if (cursor.date === null) {
    return Prisma.sql`AND ("date" IS NULL AND "id" COLLATE "C" > ${cursor.id}::text COLLATE "C")`;
  }
  return Prisma.sql`AND (
    "date" IS NULL OR
    "date" COLLATE "C" < ${cursor.date}::text COLLATE "C" OR
    ("date" = ${cursor.date}::text AND "id" COLLATE "C" > ${cursor.id}::text COLLATE "C")
  )`;
}

export class RlsPrismaLegacyPayoutHistoryRepository implements LegacyPayoutHistoryReader {
  constructor(private readonly client: PrismaClient) {}

  async listCandidates(tenantId: string, scope: LegacyPayoutScopeRestriction, filter: LegacyPayoutFilter, page: LegacyPayoutPage): Promise<{ candidates: readonly LegacyPayoutCandidate[]; hasMore: boolean }> {
    const rows = await withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<CandidateRow[]>(Prisma.sql`
      SELECT "group_key", "id", "branch_id", "yard_id", "process_id", "date" FROM (${payoutGroups(tenantId)}) payout
      WHERE true
        ${scopeWhere(scope)}
        ${afterCursor(page.cursor)}
        ${filterWhere(filter)}
      ORDER BY "date" COLLATE "C" DESC NULLS LAST, "id" COLLATE "C"
      LIMIT ${page.limit + 1}`));
    return { candidates: rows.slice(0, page.limit).map(mapCandidate), hasMore: rows.length > page.limit };
  }

  async countCandidates(tenantId: string, scope: LegacyPayoutScopeRestriction, filter: LegacyPayoutFilter): Promise<number> {
    const rows = await withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*)::bigint AS "count" FROM (${payoutGroups(tenantId)}) payout
      WHERE true
        ${scopeWhere(scope)}
        ${filterWhere(filter)}`));
    return Number(rows[0]?.count ?? 0n);
  }

  async findCandidate(tenantId: string, recordId: string): Promise<LegacyPayoutCandidate | null> {
    const [row] = await withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<CandidateRow[]>(payoutGroups(tenantId, Prisma.sql`
      WHERE part."group_key" = (SELECT chosen."group_key" FROM (${payoutParts(tenantId)}) chosen WHERE chosen."id" = ${recordId})`)));
    return row ? mapCandidate(row) : null;
  }

  async listPartsForGroups(tenantId: string, groupKeys: readonly string[]): Promise<readonly LegacyPayoutPartRow[]> {
    if (groupKeys.length === 0) return [];
    return withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<LegacyPayoutPartRow[]>(Prisma.sql`
      SELECT part."id" AS "recordId", part."group_key" AS "groupKey", part."payload", part."balance_in_cents" AS "balanceInCents" FROM (${payoutParts(tenantId)}) part
      WHERE part."group_key" = ANY(${[...groupKeys]}::text[]) ORDER BY part."group_key", part."id"`));
  }
}
