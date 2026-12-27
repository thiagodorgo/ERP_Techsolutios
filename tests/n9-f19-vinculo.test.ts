import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";

import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { FiscalChargeLinkService, type FiscalLinkInputs, type FiscalLinkYard } from "../src/modules/fiscal/fiscal-charge-link.js";
import { MemoryFiscalLinkStore } from "../src/modules/fiscal/fiscal-charge-link-memory.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";

test("T-1 as quatro portas exigem fiscal_config:manage", async () => {
  const app = express();
  app.use((request, _response, next) => {
    request.actor = {
      tenantId: "00000000-0000-4000-8000-000000000001",
      userId: "00000000-0000-4000-8000-000000000002",
      email: "fiscal@example.test", roles: ["manager"], authType: "jwt",
    };
    next();
  });
  app.use(createFiscalRouter(undefined, undefined, async () => ({
    roles: ["manager"], permissions: ["fiscal_documents:read"], deniedPermissions: [],
  })));
  const server = app.listen(0, "127.0.0.1");
  try {
    const baseUrl = await getBaseUrl(server);
    const yard = "/fiscal/yards/00000000-0000-4000-8000-000000000003/charge-service-links";
    const classification = "/fiscal/service-classifications/00000000-0000-4000-8000-000000000004";
    for (const [method, path] of [
      ["GET", yard], ["PUT", yard], ["PUT", classification + "/municipal-evidence"],
      ["POST", classification + "/activate"],
    ] as const) {
      const response = await requestJson(baseUrl, path, { method });
      assert.equal(response.status, 403, method + " " + path);
    }
  } finally {
    await closeServer(server);
  }
});

const org = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
const actor: FiscalActor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["fiscal_config:manage"] };
const municipalSourceRef = "https://municipio.example/diario/2026-01/lei-1#14.01";

function fixture() {
  let now = new Date("2026-03-01T15:00:00Z");
  const fiscal = new InMemoryFiscalRepository();
  const yard: FiscalLinkYard = { id: randomUUID(), name: "A", branchId: randomUUID(), cityIbgeCode: "3550308", active: true };
  const other: FiscalLinkYard = { id: randomUUID(), name: "B", branchId: randomUUID(), cityIbgeCode: "3304557", active: true };
  const noBranch = { ...yard, id: randomUUID(), branchId: null };
  const item = randomUUID(), noTariff = randomUUID(), historicalItem = randomUUID(), daily = randomUUID();
  const store = new MemoryFiscalLinkStore(fiscal, {
    yards: async (tenantId) => tenantId === actor.tenantId ? [yard, other, noBranch] : [],
    inputs: async (_tenantId, selected): Promise<FiscalLinkInputs> => ({
      items: [
        { id: item, name: "Item", active: true }, { id: noTariff, name: "Sem tarifa", active: true },
        { id: historicalItem, name: "Arquivado", active: false }, { id: daily, name: "Diária", active: true },
      ],
      contexts: [{ scope: "PUBLIC_AGREEMENT", branchId: selected.branchId ?? undefined, dailyServiceCatalogId: daily }],
      historical: selected.id === yard.id ? [{ kind: "ADDITIONAL", serviceCatalogId: historicalItem, tariffId: randomUUID(), billingMode: "UNIT" }] : [],
      resolveTariff: async ({ branchId, serviceCatalogId }) => {
        if (branchId !== yard.branchId) return undefined;
        if (serviceCatalogId === item) return { billingMode: "UNIT" } as Tariff;
        if (serviceCatalogId === daily) return { billingMode: "DAILY" } as Tariff;
        return undefined;
      },
    }),
  });
  const service = new FiscalChargeLinkService(store, () => now);
  const add = (serviceCode: string, branchId?: string, extra = {}) => fiscal.createServiceClassification({
    tenantId: actor.tenantId, createdBy: actor.userId, serviceCode, description: serviceCode,
    isCte: false, isWithheld: false, branchId, allBranches: !branchId, effectiveFrom: "2026-03-01", ...extra,
  });
  const evidence = (id: string, ibge = yard.cityIbgeCode!, scope = org) =>
    service.evidence(actor, scope, id, { serviceMunicipalityCode: ibge, municipalServiceCode: "14.01", municipalSourceRef });
  const publish = async (id: string, ibge = yard.cityIbgeCode!) => {
    assert.equal((await evidence(id, ibge)).status, "DRAFT");
    assert.equal((await service.activate(actor, org, id)).status, "ACTIVE");
  };
  const manual = (classificationId: string | null) => ({ kind: "ADDITIONAL", serviceCatalogId: null, classificationId });
  const list = (id = yard.id) => service.list(actor, org, id);
  const setDate = (date: string) => { now = new Date(date); };
  return { yard, other, noBranch, item, noTariff, historicalItem, daily, service, add, evidence, publish, manual, list, setDate };
}

test("T-1 M-1 município divergente fica fora das opções e recusa vínculo", async () => {
  const f = fixture();
  const local = await f.add("SÃO PAULO");
  const outside = await f.add("RIO");
  await f.publish(local.id);
  await f.publish(outside.id, "3304557");
  for (const [yard, expected] of [[f.yard, local], [f.other, outside]] as const) {
    const { entries } = await f.list(yard.id);
    assert.deepEqual(entries.find((entry) => entry.kind === "ADDITIONAL" && !entry.serviceCatalogId)?.options.map((option) => [
      option.id, option.municipalServiceCode,
    ]), [[expected.id, "14.01"]]);
  }
  await assert.rejects(f.service.save(actor, org, f.yard.id, f.manual(outside.id)), { reason: "classification_municipality_mismatch" });
});

test("T-1 M-1b filial é a do pátio e pátio sem filial só aceita geral", async () => {
  const f = fixture();
  const local = await f.add("LOCAL", f.yard.branchId!);
  const outside = await f.add("OUTRA FILIAL", f.other.branchId!);
  const general = await f.add("GERAL");
  await Promise.all([f.publish(local.id), f.publish(outside.id), f.publish(general.id)]);
  const options = async (id: string) => (await f.list(id)).entries[0]?.options.map((option) => option.id).sort();
  assert.deepEqual(await options(f.yard.id), [local.id, general.id].sort());
  assert.deepEqual(await options(f.noBranch.id), [general.id]);
  await assert.rejects(f.service.save(actor, org, f.yard.id, f.manual(outside.id)), { statusCode: 404, reason: "not_found" });
});

test("T-1 M-1c item existente sem tarifa ou lançamento local não é cobrável", async () => {
  const f = fixture();
  const local = await f.add("LOCAL");
  await f.publish(local.id);
  await f.service.save(actor, org, f.yard.id, f.manual(local.id));
  const key = (kind: string, serviceCatalogId: string) => ({ kind, serviceCatalogId, classificationId: local.id });
  await assert.rejects(f.service.save(actor, org, f.yard.id, key("ADDITIONAL", f.noTariff)), { reason: "charge_item_not_billable" });
  await assert.rejects(f.service.save(actor, org, f.yard.id, key("ADDITIONAL", f.daily)), { reason: "charge_item_not_billable" });
  assert.equal((await f.service.save(actor, org, f.yard.id, key("DAILY", f.daily))).classificationId, local.id);
  assert.equal((await f.service.save(actor, org, f.yard.id, key("ADDITIONAL", f.historicalItem))).classificationId, local.id);
  const catalogued = (await f.list()).entries.find((entry) => entry.kind === "ADDITIONAL" && entry.serviceCatalogId === f.item);
  assert.equal(catalogued?.classificationId, null);
  assert.equal(catalogued?.status, "unlinked");
  assert.equal((await f.list(f.other.id)).entries.some((entry) => entry.serviceCatalogId === f.historicalItem), false);
});

test("T-1 ativação explícita, vigência exclusiva no fim, vínculo invalidado e limpeza", async () => {
  const f = fixture();
  const classification = await f.add("VIGÊNCIA", undefined, { effectiveTo: "2026-03-02" });
  const cte = await f.add("CTE", undefined, { isCte: true });
  const draft = await f.add("SEM FONTE");
  await assert.rejects(f.evidence(cte.id), { reason: "classification_evidence_not_editable" });
  await assert.rejects(f.service.activate(actor, org, draft.id), { reason: "classification_not_publishable" });
  await f.evidence(classification.id);
  await assert.rejects(f.service.save(actor, org, f.yard.id, f.manual(classification.id)), { reason: "classification_not_active" });
  assert.equal((await f.service.activate(actor, org, classification.id)).approvedBy, actor.userId);
  await f.service.save(actor, org, f.yard.id, f.manual(classification.id));
  assert.equal((await f.list()).entries[0]?.status, "linked");
  f.setDate("2026-03-02T03:00:00Z");
  const invalidated = (await f.list()).entries[0];
  assert.equal(invalidated?.classificationId, classification.id);
  assert.equal(invalidated?.status, "invalidated");
  assert.equal(invalidated?.reason, "classification_not_effective");
  assert.equal((await f.service.save(actor, org, f.yard.id, f.manual(null))).classificationId, null);
  assert.equal((await f.list()).entries[0]?.status, "unlinked");
});

test("T-1 autorização pessoal do pátio e autorização de escrita independente", async () => {
  const f = fixture();
  const local = await f.add("FILIAL", f.yard.branchId!);
  const general = await f.add("ORGANIZAÇÃO");
  const personal = resolveUserAccessScope([{ type: "YARD", resourceId: f.yard.id }]);
  const branch = resolveUserAccessScope([{ type: "BRANCH", resourceId: f.yard.branchId }]);
  await assert.rejects(f.evidence(local.id, f.yard.cityIbgeCode!, personal), { statusCode: 404 });
  await assert.rejects(f.evidence(general.id, f.yard.cityIbgeCode!, branch), { statusCode: 404 });
  await assert.rejects(f.service.list(actor, branch, f.yard.id), { statusCode: 404 });
  await assert.rejects(f.service.list(actor, personal, f.other.id), { statusCode: 404 });
  await f.evidence(local.id, f.yard.cityIbgeCode!, branch);
  await f.service.activate(actor, branch, local.id);
  assert.equal((await f.service.save(actor, personal, f.yard.id, f.manual(local.id))).status, "linked");
});
