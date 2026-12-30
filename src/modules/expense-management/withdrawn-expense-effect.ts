import type { Prisma, PrismaClient } from "@prisma/client";

import type { ExpenseItem } from "./expense-management.types.js";

export const EXPENSE_WITHDRAWN_REASON = "expense_withdrawn";

const LOCK = {
  fuel_log: (client: Client, tenantId: string, id: string) =>
    client.$queryRaw`SELECT id FROM fuel_logs WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`,
  damage: (client: Client, tenantId: string, id: string) =>
    client.$queryRaw`SELECT id FROM damages WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`,
  maintenance_order: (client: Client, tenantId: string, id: string) =>
    client.$queryRaw`SELECT id FROM maintenance_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`,
};

type Client = Pick<PrismaClient | Prisma.TransactionClient, "$queryRaw" | "expenseItem">;

/**
 * O registro da Frota que nasceu de um gasto retirado do relatório não volta a valer: o autor lança o gasto de novo.
 * Chamado por quem grava `is_active = true`, na transação dela. A trava da linha é a mesma que a retirada usa: quem
 * espera por ela já lê o gasto como retirado.
 */
export async function assertExpenseNotWithdrawn(
  client: Client,
  input: { readonly tenantId: string; readonly kind: NonNullable<ExpenseItem["fleetEffectKind"]>; readonly id: string },
  refuse: (reason: string, message: string) => Error,
): Promise<void> {
  const { tenantId, kind, id } = input;
  await LOCK[kind](client, tenantId, id);
  const withdrawn = await client.expenseItem.findFirst({
    where: { tenant_id: tenantId, fleet_effect_kind: kind, fleet_effect_id: id, withdrawn_at: { not: null } },
    select: { id: true },
  });
  if (!withdrawn) return;
  throw refuse(EXPENSE_WITHDRAWN_REASON, "O autor retirou este gasto do relatório de despesas. Para voltar a contar, lance o gasto de novo.");
}
