import { Prisma } from "@prisma/client";

// B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 2, §3 item 2 e item 3) — a regra de pátio da OS do orçamento, em SQL, num lugar
// só. A lista usa este predicado; o detalhe (item) usa a MESMA regra em JS (resolveServiceQuoteOsYard, em
// service-quote.service.ts), e o teste T-OE-03 compara as duas nas situações do §4.6.
//
// A OS que dá o pátio é a efetiva (`wo_eff.id = COALESCE(q.work_order_id, q.created_work_order_id)`): a OS de
// ORIGEM ou, quando o orçamento nasceu de um approve, a OS CRIADA na aprovação (§1 e §3 item 3 do plano — "de
// origem, ou a criada na aprovação"; depois do approve a OS nova só passa a valer quando tiver pátio).
//
// Regra do pátio efetivo da OS de um orçamento (`eff.yard_id`):
//   · custódia não anulada vence: exatamente UM processo `impound_processes` não-anulado com pátio → esse pátio;
//   · custódia existe mas não é "um só com pátio" (sem pátio, ou 2+ processos) → nenhum (autor só);
//   · nenhuma custódia → o pátio da OS pela unidade (COALESCE(wo.yard_id, au.default_yard_id) — o resolvedor do mapa);
//   · sem OS (wo_eff.id NULL) → nenhum (autor só).

export type ServiceQuoteYardScope = {
  readonly yardIds: readonly string[];
  readonly actorUserId: string;
};

// Os LATERAL que põem `wo_eff`, `custody`, `custody_open`, `unit` e `eff` em escopo da consulta da lista (`q` = service_quotes).
export function quoteScopeLateralJoins(): Prisma.Sql {
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT COALESCE(q.work_order_id, q.created_work_order_id) AS id
    ) wo_eff ON true
    LEFT JOIN LATERAL (
      SELECT MIN(ip.yard_id::text)::uuid AS yard_id, COUNT(*)::int AS with_yard
        FROM impound_processes ip
       WHERE ip.tenant_id = q.tenant_id
         AND ip.service_order_id = wo_eff.id
         AND ip.voided_at IS NULL
         AND ip.yard_id IS NOT NULL
    ) custody ON true
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS any_custody
        FROM impound_processes ip
       WHERE ip.tenant_id = q.tenant_id
         AND ip.service_order_id = wo_eff.id
         AND ip.voided_at IS NULL
    ) custody_open ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(wo.yard_id, au.default_yard_id) AS default_yard_id
        FROM work_orders wo
        LEFT JOIN authority_units au ON au.tenant_id = wo.tenant_id AND au.id = wo.authority_unit_id
       WHERE wo.tenant_id = q.tenant_id AND wo.id = wo_eff.id
    ) unit ON true
    LEFT JOIN LATERAL (
      SELECT CASE
               WHEN custody_open.any_custody > 0 AND custody.with_yard <> 1 THEN NULL
               ELSE COALESCE(custody.yard_id, unit.default_yard_id) -- custodia vence
             END AS yard_id
    ) eff ON true
  `;
}

// Antes dos ramos de OS e de autor, exige acesso ao pátio gravado quando há um.
export function quoteVisibleSql(visibleTo: ServiceQuoteYardScope): Prisma.Sql {
  return Prisma.sql`(
    (q.yard_id IS NULL OR q.yard_id = ANY(${[...visibleTo.yardIds]}::uuid[])) -- ORC-COMPLETO:patio-gravado
    AND (
      (wo_eff.id IS NULL AND (q.yard_id IS NOT NULL OR q.created_by = ${visibleTo.actorUserId}::uuid))
      OR (wo_eff.id IS NOT NULL AND eff.yard_id = ANY(${[...visibleTo.yardIds]}::uuid[]))
      OR (wo_eff.id IS NOT NULL AND eff.yard_id IS NULL AND q.created_by = ${visibleTo.actorUserId}::uuid)
    )
  )`;
}
