import type { YardRepository } from "../yard/yard.repository.js";

export async function capForActiveYards(yards: Pick<YardRepository, "listYards">, tenantId: string, perYardCap: number): Promise<number> {
  const { total } = await yards.listYards({ tenantId, active: true, limit: 1, offset: 0 });
  const cap = perYardCap * total;
  return Number.isSafeInteger(cap) && cap > 0 ? cap : 0;
}
