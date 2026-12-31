import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import {
  SEARCH_ACCENTED_CHARACTERS,
  SEARCH_PLAIN_CHARACTERS,
  escapeLikeNeedle,
  normalizeSearchText,
} from "../financial-titles/financial-title.validators.js";
import type { FinancialSettlementRepository } from "./financial-settlement.repository.js";
import type {
  FinancialSettlementAggregate,
  FinancialSettlementItem,
  ListFinancialSettlementInput,
  ListFinancialSettlementPage,
} from "./financial-settlement.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// B-LEG-M04-03a (R9) — a data CIVIL do PAGAMENTO, no fuso do negócio. O vencimento não entra aqui: nas
// listas de liquidado o período é a data em que o dinheiro andou (paridade financeiro-008/012). Alvo da
// mutação M2 (trocar o pagamento pelo vencimento).
const OCCURRED_CIVIL_DATE = Prisma.sql`((e.occurred_at AT TIME ZONE ${BUSINESS_TIMEZONE})::date)`;

type SettlementRow = {
  readonly entry_id: string;
  readonly title_id: string;
  readonly occurred_at: Date;
  readonly amount_cents: string;
  readonly abatement_cents: string;
  readonly abatement_origin: string | null;
  readonly author_missing: boolean;
  readonly payment_method: string;
  readonly account_id: string;
  readonly party_name: string;
  readonly document: string | null;
};

// B-LEG-M04-03a (§5.1) — SQL cru de propósito: `reversal_of` é escalar sem relação inversa no schema,
// então "não tem estorno ativo" (NOT EXISTS) não é expressível em filtro relacional do Prisma, e o total
// tem de sair do MESMO predicado das linhas (R8).
export class PrismaFinancialSettlementRepository implements FinancialSettlementRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async list(input: ListFinancialSettlementInput): Promise<ListFinancialSettlementPage> {
    const filters = [Prisma.sql`e.tenant_id = ${input.tenantId}::uuid`, ...buildSettlementFilters(input)];
    const rows = await this.client.$queryRaw<Array<SettlementRow>>`
      SELECT e.id AS entry_id,
             e.title_id,
             e.occurred_at,
             (e.amount * 100)::bigint::text AS amount_cents,
             COALESCE((a.amount * 100)::bigint, 0)::text AS abatement_cents,
             a.origin AS abatement_origin,
             a.created_by IS NULL AS author_missing,
             e.payment_method,
             e.account_id,
             t.party_name,
             t.document
        FROM financial_entries e
        JOIN financial_titles t ON t.id = e.title_id AND t.tenant_id = e.tenant_id
        LEFT JOIN financial_title_abatements a
          ON a.tenant_id = e.tenant_id AND a.settlement_entry_id = e.id AND a.reverses_abatement_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM financial_title_abatements ar WHERE ar.tenant_id = a.tenant_id AND ar.reverses_abatement_id = a.id)
       WHERE ${Prisma.join(filters, " AND ")}
       ORDER BY e.occurred_at DESC, e.id DESC
       LIMIT ${input.limit} OFFSET ${input.offset}
    `;
    return { items: rows.map(mapSettlementRow), limit: input.limit, offset: input.offset };
  }

  // R8 — contagem e soma do RECORTE INTEIRO, no SQL e antes de qualquer LIMIT (M4), pelo mesmo
  // predicado da página. Só dinheiro (R2): o valor é o do LANÇAMENTO, nunca o nominal do título (M5).
  async aggregate(input: ListFinancialSettlementInput): Promise<FinancialSettlementAggregate> {
    const filters = [Prisma.sql`e.tenant_id = ${input.tenantId}::uuid`, ...buildSettlementFilters(input)];
    const rows = await this.client.$queryRaw<Array<{ row_count: number; amount_cents: string }>>`
      SELECT COUNT(*)::int AS row_count,
             COALESCE(SUM(scope.amount_cents), 0)::bigint::text AS amount_cents
        FROM (
          SELECT (e.amount * 100)::bigint AS amount_cents
            FROM financial_entries e
            JOIN financial_titles t ON t.id = e.title_id AND t.tenant_id = e.tenant_id
           WHERE ${Prisma.join(filters, " AND ")}
        ) AS scope
    `;
    const row = rows[0];
    return { count: Number(row?.row_count ?? 0), amountCents: Number(row?.amount_cents ?? "0") };
  }
}

export class RlsPrismaFinancialSettlementRepository implements FinancialSettlementRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  list(input: ListFinancialSettlementInput): Promise<ListFinancialSettlementPage> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialSettlementRepository(tx).list(input));
  }

  aggregate(input: ListFinancialSettlementInput): Promise<FinancialSettlementAggregate> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialSettlementRepository(tx).aggregate(input));
  }
}

export async function createPrismaFinancialSettlementRepository(): Promise<RlsPrismaFinancialSettlementRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialSettlementRepository(prisma);
}

// B-LEG-M04-03a (§5.1, R8, R9) — o predicado ÚNICO das liquidações, SEM a linha da organização (cada
// consulta acrescenta a sua). Usado pelas duas consultas: é o que faz o total ser o do recorte inteiro.
function buildSettlementFilters(input: ListFinancialSettlementInput): Prisma.Sql[] {
  const filters: Prisma.Sql[] = [
    Prisma.sql`e.deleted_at IS NULL`,
    // Avulso (sem título) não é liquidação.
    Prisma.sql`e.title_id IS NOT NULL`,
    // Contra-lançamento (estorno) não é liquidação.
    Prisma.sql`e.reversal_of IS NULL`,
    // Lançamento com estorno ATIVO não é liquidação: o dinheiro voltou (A3). Alvo da mutação M7.
    Prisma.sql`NOT EXISTS (SELECT 1 FROM financial_entries rev WHERE rev.reversal_of = e.id AND rev.deleted_at IS NULL)`,
  ];
  // B-LEG-M04-02a (§3.1) — o recorte de lado vale nas linhas E no total (M9).
  if (input.directions !== undefined) filters.push(Prisma.sql`t.direction = ANY(${[...input.directions]}::text[])`);
  if (input.partyId !== undefined) filters.push(Prisma.sql`t.party_id = ${input.partyId}::uuid`);
  if (input.costCenterId !== undefined) filters.push(Prisma.sql`t.cost_center_id = ${input.costCenterId}::uuid`);
  if (input.financialCategoryId !== undefined) filters.push(Prisma.sql`t.financial_category_id = ${input.financialCategoryId}::uuid`);
  if (input.originCategoryId !== undefined) filters.push(Prisma.sql`t.origin_category_id = ${input.originCategoryId}::uuid`);
  // Forma PREVISTA (do título) e conta onde o dinheiro andou (do lançamento) são filtros diferentes.
  if (input.documentTypeId !== undefined) filters.push(Prisma.sql`t.document_type_id = ${input.documentTypeId}::uuid`);
  if (input.accountId !== undefined) filters.push(Prisma.sql`e.account_id = ${input.accountId}::uuid`);
  if (input.paymentMethod !== undefined) filters.push(Prisma.sql`e.payment_method = ${input.paymentMethod}`);
  if (input.partyName !== undefined) filters.push(Prisma.sql`${normalizedTitleColumn("party_name")} LIKE ${likePattern(input.partyName)}`);
  if (input.search !== undefined) {
    const documentMatch = Prisma.sql`${normalizedTitleColumn("document")} LIKE ${likePattern(input.search)}`;
    filters.push(input.searchDocumentOnly
      ? documentMatch
      : Prisma.sql`(${normalizedTitleColumn("party_name")} LIKE ${likePattern(input.search)} OR ${documentMatch})`);
  }
  if (input.occurredCivilFrom !== undefined) filters.push(Prisma.sql`${OCCURRED_CIVIL_DATE} >= ${input.occurredCivilFrom}::date`);
  if (input.occurredCivilTo !== undefined) filters.push(Prisma.sql`${OCCURRED_CIVIL_DATE} <= ${input.occurredCivilTo}::date`);
  // B-SEG-FINANCEIRO-PATIO (§4.4-1) — a linha aparece quando o lançamento E o título são do alcance. O mesmo
  // predicado serve às linhas e à soma; lista vazia falha fechado (= ANY('{}')).
  if (input.yardIds !== undefined) filters.push(yardFilterOf("e", input.yardIds), yardFilterOf("t", input.yardIds)); // recorte recebidos
  return filters;
}

function yardFilterOf(alias: string, yardIds: readonly string[]): Prisma.Sql {
  return Prisma.sql`${Prisma.raw(alias)}.yard_id = ANY(${[...yardIds]}::uuid[])`;
}

// Busca NORMALIZADA (sem acento, sem maiúsculas) com o MESMO mapa de acentos do lado TS (uma verdade só).
function normalizedTitleColumn(column: "party_name" | "document"): Prisma.Sql {
  return Prisma.sql`translate(lower(btrim(coalesce(t.${Prisma.raw(column)}, ''))), ${SEARCH_ACCENTED_CHARACTERS}, ${SEARCH_PLAIN_CHARACTERS})`;
}

function likePattern(needle: string): string {
  return `%${escapeLikeNeedle(normalizeSearchText(needle))}%`;
}

function mapSettlementRow(row: SettlementRow): FinancialSettlementItem {
  return {
    entryId: row.entry_id,
    titleId: row.title_id,
    occurredAt: row.occurred_at,
    amountCents: Number(row.amount_cents),
    abatementCents: Number(row.abatement_cents),
    ...(row.abatement_origin === "legacy" ? { legacyDifference: true as const, ...(row.author_missing ? { authorMissing: true as const } : {}) } : {}),
    paymentMethod: row.payment_method,
    accountId: row.account_id,
    partyName: row.party_name,
    document: row.document ?? undefined,
  };
}
