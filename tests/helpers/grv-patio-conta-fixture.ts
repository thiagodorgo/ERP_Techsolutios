// B-GRV-PATIO-INTEGRACOES (CA-05) — fixture de MEMÓRIA, só arranjo: a baixa manual em dinheiro só entra na conta
// cadastrada do pátio do processo. Os testes de memória que já faziam baixa abriam o processo fora de pátio; este
// ajudante põe o processo num pátio da organização (vaga própria) e faz da primeira conta semeada a conta do pátio.
// Nenhuma asserção muda: quem usa só ganha o arranjo que a regra nova exige.
import { getMemoryImpoundRepositoryForTests } from "../../src/modules/impound/impound.service.js";
import { getMemoryYardRepositoryForTests } from "../../src/modules/yard/yard.service.js";

const yardByTenant = new Map<string, string>();

async function tenantYardId(tenantId: string): Promise<string> {
  const yards = getMemoryYardRepositoryForTests();
  const known = yardByTenant.get(tenantId);
  if (known && (await yards.findYardById(tenantId, known))) return known;
  const yard = await yards.createYard({ tenantId, name: "Pátio da baixa", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  yardByTenant.set(tenantId, yard.id);
  return yard.id;
}

/** Põe o processo (ainda sem pátio) numa vaga própria do pátio da organização. */
export async function placeProcessInTenantYard(tenantId: string, processId: string): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.findProcessById(tenantId, processId);
  if (!process || process.yardId) return;
  const yards = getMemoryYardRepositoryForTests();
  const yardId = await tenantYardId(tenantId);
  const tag = processId.slice(0, 8);
  const area = await yards.createArea({ tenantId, yardId, kind: "BLOCK", name: `Q-${tag}` });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: `S-${tag}` });
  await impound.assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });
}

/** A primeira conta semeada da organização vira a conta cadastrada do pátio da organização. */
export async function setTenantYardAccountIfEmpty(tenantId: string, accountId: string): Promise<void> {
  const yards = getMemoryYardRepositoryForTests();
  const yardId = await tenantYardId(tenantId);
  const yard = await yards.findYardById(tenantId, yardId);
  if (yard && !yard.financialAccountId) {
    await yards.updateYard({ tenantId, yardId, financialAccountId: accountId });
  }
}

/** Processo que já está num pátio (criado pelo próprio teste): a conta vira a do pátio dele, se o pátio não tem. */
export async function setProcessYardAccountIfEmpty(tenantId: string, processId: string, accountId: string): Promise<void> {
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  if (!process?.yardId) {
    await placeProcessInTenantYard(tenantId, processId);
    await setTenantYardAccountIfEmpty(tenantId, accountId);
    return;
  }
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.findYardById(tenantId, process.yardId);
  if (yard && !yard.financialAccountId) {
    await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: accountId });
  }
}

/** Ajudantes de "quita tudo" que criam a conta na hora: a conta nova passa a ser a cadastrada do pátio do processo. */
export async function setProcessYardAccount(tenantId: string, processId: string, accountId: string): Promise<void> {
  await placeProcessInTenantYard(tenantId, processId);
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  if (!process?.yardId) return;
  await getMemoryYardRepositoryForTests().updateYard({ tenantId, yardId: process.yardId, financialAccountId: accountId });
}
