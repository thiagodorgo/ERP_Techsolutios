import { randomUUID } from "node:crypto";

export async function seedMemoryTitleAccount(tenantId: string): Promise<string> {
  const { getMemoryFinancialAccountRepositoryForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: "Conta prevista " + randomUUID(),
    kind: "bank",
    currency: "BRL",
    openingBalance: 0,
  });
  return account.id;
}
