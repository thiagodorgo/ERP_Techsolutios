import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  FiscalChargeLinkService,
  resolveChargeFiscalEligibility,
  type FiscalLinkInputs,
  type FiscalLinkYard,
} from "../src/modules/fiscal/fiscal-charge-link.js";
import { MemoryFiscalLinkStore } from "../src/modules/fiscal/fiscal-charge-link-memory.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";

const org = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
const actor: FiscalActor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["fiscal_config:manage"] };

function fixture() {
  const fiscal = new InMemoryFiscalRepository();
  const yard: FiscalLinkYard = { id: randomUUID(), name: "A", branchId: randomUUID(), cityIbgeCode: "3550308", active: true };
  const item = randomUUID();
  const store = new MemoryFiscalLinkStore(fiscal, {
    yards: async (tenantId) => (tenantId === actor.tenantId ? [yard] : []),
    inputs: async (_tenantId, selected): Promise<FiscalLinkInputs> => ({
      items: [{ id: item, name: "Reboque", active: true }],
      contexts: [{ scope: "PUBLIC_AGREEMENT", branchId: selected.branchId ?? undefined }],
      historical: [],
      resolveTariff: async ({ branchId, serviceCatalogId }) => {
        if (branchId !== yard.branchId) return undefined;
        if (serviceCatalogId === item) return { billingMode: "UNIT" } as Tariff;
        return undefined;
      },
    }),
  });
  const service = new FiscalChargeLinkService(store, () => new Date("2026-03-01T15:00:00Z"));
  const add = (fullName: string, extra: Record<string, unknown> = {}) =>
    fiscal.createServiceClassification({
      tenantId: actor.tenantId, createdBy: actor.userId, serviceCode: fullName, description: fullName,
      isCte: false, isWithheld: false, branchId: undefined, allBranches: true, effectiveFrom: "2026-03-01", ...extra,
    });
  const removal = (classificationId: string | null) => ({ kind: "REMOVAL" as const, serviceCatalogId: item, classificationId });
  const list = () => service.list(actor, org, yard.id);
  return { yard, item, service, add, removal, list };
}

// T-CV-02 · vínculo genérico (P-03-7): o PUT/GET de charge-service-links aceita uma classificação
// de transporte CT-e aprovada, sem abrir a emissão NFS-e (a elegibilidade de emissão continua
// recusando isCte). Classe não aprovada é recusada no vínculo.
test("vinculo genérico persiste classe CT-e aprovada e mantém a emissão NFS-e fechada", async () => {
  const f = fixture();
  const cte = await f.add("CT-e transporte", { isCte: true });

  // Classe CT-e sem aprovação (DRAFT) não vincula.
  await assert.rejects(f.service.save(actor, org, f.yard.id, f.removal(cte.id)), { reason: "classification_cte_not_approved" });

  // Aprovação estadual (aqui sintética): a 03a transição DRAFT→aprovada com evidência versionada.
  const approved = cte as unknown as { status: string; approvedBy?: string; approvedAt?: Date };
  approved.status = "ACTIVE";
  approved.approvedBy = actor.userId;
  approved.approvedAt = new Date("2026-03-01T00:00:00Z");

  // Vínculo persistido.
  const saved = await f.service.save(actor, org, f.yard.id, f.removal(cte.id));
  assert.equal(saved.status, "linked");
  assert.equal(saved.classificationId, cte.id);

  // GET reflete o vínculo CT-e, sem inventar opção municipal de NFS-e.
  const entry = (await f.list()).entries.find((row) => row.kind === "REMOVAL" && row.serviceCatalogId === f.item);
  assert.ok(entry);
  assert.equal(entry.classificationId, cte.id);
  assert.equal(entry.status, "linked");
  assert.equal(entry.reason, null);
  assert.equal(entry.options.some((option) => option.id === cte.id), false);

  // A guarda de EMISSÃO continua fechada para isCte (a separação não abriu a NFS-e).
  const emissionReason = resolveChargeFiscalEligibility(
    f.yard, { kind: "REMOVAL", serviceCatalogId: f.item },
    { billableKeys: [{ kind: "REMOVAL", serviceCatalogId: f.item }], classification: cte },
    "2026-03-01",
  );
  assert.equal(emissionReason, "classification_cte");

  // Desvincular limpa o vínculo (paridade do caminho municipal).
  assert.equal((await f.service.save(actor, org, f.yard.id, f.removal(null))).classificationId, null);
  assert.equal((await f.list()).entries.find((row) => row.kind === "REMOVAL" && row.serviceCatalogId === f.item)?.status, "unlinked");
});

test("CT-e fora do recorte de filial não vincula", async () => {
  const f = fixture();
  const wrongBranch = await f.add("CT-e outra filial", { isCte: true, branchId: randomUUID(), allBranches: false });
  const approved = wrongBranch as unknown as { status: string; approvedBy?: string; approvedAt?: Date };
  approved.status = "ACTIVE";
  approved.approvedBy = actor.userId;
  approved.approvedAt = new Date("2026-03-01T00:00:00Z");
  await assert.rejects(f.service.save(actor, org, f.yard.id, f.removal(wrongBranch.id)), { statusCode: 404, reason: "not_found" });
});