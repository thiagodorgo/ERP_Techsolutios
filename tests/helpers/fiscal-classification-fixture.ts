import { InMemoryFiscalRepository } from "../../src/modules/fiscal/fiscal.repository.js";

export async function seedActiveRemovalClassification(tenantId: string, actorId: string) {
  const fiscal = new InMemoryFiscalRepository();
  const actor = { tenantId, userId: actorId, roles: [], permissions: [] };
  const classification = await fiscal.createServiceClassification({
    tenantId, createdBy: actorId, serviceCode: "06.04", description: "Remoção",
    isCte: false, isWithheld: false, allBranches: true,
  });
  fiscal.changeMunicipalClassification(actor, classification.id, {
    serviceMunicipalityCode: "3550308",
    municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
  });
  return fiscal.changeMunicipalClassification(actor, classification.id, { approvedAt: new Date() });
}
