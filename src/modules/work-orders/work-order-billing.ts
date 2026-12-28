import { env } from "../../config/env.js";
import { roundMoney } from "../tariffs/financial-item.shape.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import type { WorkOrderActorContext } from "./work-order.types.js";

// B-LEG-M04-07 07e — a situação de FATURAMENTO da OS para a lista e o detalhe de GET /work-orders.
//
// REGRA DA CASA (citada, não reinventada): faturar a OS = cunhar um Título A RECEBER ligado a ela
// (`WorkOrderInvoicingService.invoice`, src/modules/work-order-financials/work-order-financial.service.ts:427-508),
// que congela a Σ dos itens FATURÁVEIS — ativos (deleted_at NULL) E ainda não faturados (invoiced_at NULL),
// src/modules/work-order-financials/work-order-financial.repository.ts:14 — e carimba os itens na mesma
// transação (D-Ω4-C1).
//
// TÍTULO VÁLIDO para este corte: direction "receivable", vivo (deleted_at NULL) e status ≠ "cancelled"
// (mandato: título cancelado não conta como faturado). O COMPLEMENTAR conta (existe Título a receber válido
// sobre a OS) e `partially_paid` conta — pagamento parcial é título válido; não se confunde "parcialmente
// PAGA" com "sem faturar" (status ∈ {open,scheduled,partially_paid,paid,in_dispute,cancelled},
// src/modules/financial-titles/financial-title.types.ts:5).
//
// PERMISSÃO: a mesma leitura financeira da tela irmã (GET /work-orders/:id/financial-items exige
// `work_order_financials:read`, src/modules/work-order-financials/work-order-financial.routes.ts:24,44-50).
// Quem não a tem NÃO recebe a chave `billingStatus` (sem permissão, não aparece) e não usa o filtro (403).
export const WORK_ORDER_BILLING_READ_PERMISSION: Permission = "work_order_financials:read";

export function actorMayReadWorkOrderBilling(actor: WorkOrderActorContext): boolean {
  return actor.permissions.includes(WORK_ORDER_BILLING_READ_PERMISSION);
}

/**
 * Os ids, dentre `workOrderIds`, que têm um Título de faturamento VÁLIDO (a regra do cabeçalho). Uma
 * consulta só por página (padrão dos mapas de enriquecimento da lista — `describeCheckinForList`), nunca
 * N+1. Em memória lê o MESMO armazém de títulos que o faturamento usa; em banco lê `financial_titles`
 * dentro do contexto RLS da organização (defesa em profundidade — o where já leva tenant_id).
 */
export async function listInvoicedWorkOrderIds(
  tenantId: string,
  workOrderIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (workOrderIds.length === 0) return new Set();
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    // Import dinâmico: o módulo de títulos importa o de OS (service), e o ciclo estático quebraria a
    // composição — o mesmo padrão de financial-title.service.ts ("para não criar ciclo entre módulos").
    const { getMemoryFinancialTitleRepositoryForTests } = await import("../financial-titles/financial-title.service.js");
    const wanted = new Set(workOrderIds);
    const page = await getMemoryFinancialTitleRepositoryForTests().list({
      tenantId,
      includeDeleted: false,
      direction: "receivable",
      limit: Number.MAX_SAFE_INTEGER,
      offset: 0,
    });
    const invoiced = new Set<string>();
    for (const title of page.items) {
      if (title.status !== "cancelled" && title.workOrderId !== undefined && wanted.has(title.workOrderId)) {
        invoiced.add(title.workOrderId);
      }
    }
    return invoiced;
  }
  const [{ prisma }, { withTenantRls }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../../database/rls.js"),
  ]);
  const rows = await withTenantRls(prisma, tenantId, (client) =>
    client.financialTitle.findMany({
      where: {
        tenant_id: tenantId,
        work_order_id: { in: [...workOrderIds] },
        direction: "receivable",
        deleted_at: null,
        status: { not: "cancelled" },
      },
      select: { work_order_id: true },
    }),
  );
  return new Set(rows.flatMap((row) => (row.work_order_id === null ? [] : [row.work_order_id])));
}

/**
 * Σ dos itens FATURÁVEIS (ativos E ainda não faturados — a regra do faturamento citada no cabeçalho) das
 * OS do recorte, AGRUPADA POR MOEDA: dinheiro de moedas diferentes nunca se soma (cada OS é single-currency,
 * 422 currency_mismatch — work-order-financial.service.ts:127-138; currency ∈ {BRL} hoje, mas a agregação
 * não presume). Uso: `billingTotals` da memória (o Prisma agrega no próprio repositório, com groupBy).
 */
export async function sumInvoiceableItemsByCurrency(
  tenantId: string,
  workOrderIds: readonly string[],
): Promise<readonly { readonly currency: string; readonly amount: number }[]> {
  if (workOrderIds.length === 0) return [];
  const { getMemoryWorkOrderFinancialRepositoryForTests } = await import(
    "../work-order-financials/work-order-financial.service.js"
  );
  const items = getMemoryWorkOrderFinancialRepositoryForTests();
  const byCurrency = new Map<string, number>();
  for (const workOrderId of workOrderIds) {
    for (const item of await items.listInvoiceableByWorkOrder(tenantId, workOrderId)) {
      byCurrency.set(item.currency, (byCurrency.get(item.currency) ?? 0) + item.totalAmount);
    }
  }
  return [...byCurrency.entries()]
    .map(([currency, amount]) => ({ currency, amount: roundMoney(amount) }))
    .sort((left, right) => left.currency.localeCompare(right.currency));
}
