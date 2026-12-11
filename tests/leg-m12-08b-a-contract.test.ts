import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import {
  FinancialClassificationService,
  getMemoryCostCenterRepositoryForTests,
  getMemoryFinancialCategoryRepositoryForTests,
  resetFinancialClassificationRuntimeForTests,
  type FinancialClassificationActorContext,
} from "../src/modules/registry/financial-classifications/index.js";
import {
  getMemoryFinancialTitleRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
  type CreateFinancialTitleInput,
} from "../src/modules/financial-titles/index.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M12-08b-a (F1) — contrato em memória e HTTP da leitura agregada das classificações:
// último uso com relógio injetável (T-A3), sugestão por fornecedor/cliente (T-A6) e a permissão de
// leitura das três rotas novas, declaradas antes das rotas `/:id` (A8.1). O lado SQL (somas, série,
// filtro sem centro e RLS) está em tests/leg-m12-08b-a-aggregates-db.test.ts.
// -----------------------------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

function actor(tenantId: string): FinancialClassificationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["cost_centers:read", "financial_categories:read", "financial_titles:read"],
  };
}

function resetAll(): void {
  resetFinancialClassificationRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
}

function serviceAt(now: number): FinancialClassificationService {
  return new FinancialClassificationService(getMemoryCostCenterRepositoryForTests(), getMemoryFinancialCategoryRepositoryForTests(), {
    now: () => now,
  });
}

function titleInput(overrides: Partial<CreateFinancialTitleInput> & { readonly tenantId: string }): CreateFinancialTitleInput {
  return {
    direction: "payable",
    partyType: "supplier",
    partyName: "Fornecedor",
    amount: 100,
    currency: "BRL",
    issueDate: new Date("2026-03-05T12:00:00.000Z"),
    dueDate: new Date("2026-03-20T12:00:00.000Z"),
    status: "open",
    competencia: "2026-03",
    ...overrides,
  };
}

async function createTitleAt(t: TestContext, instant: number, input: CreateFinancialTitleInput) {
  t.mock.timers.setTime(instant);
  return getMemoryFinancialTitleRepositoryForTests().create(input);
}

test("T-A3 limite de 90 dias e último uso com relógio injetável", async (t) => {
  resetAll();
  const tenantId = randomUUID();
  const centers = getMemoryCostCenterRepositoryForTests();
  const used = await centers.create({ tenantId, name: "Usado recente" });
  const idle = await centers.create({ tenantId, name: "Parado" });
  const never = await centers.create({ tenantId, name: "Nunca usado" });

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-10T12:00:00.000Z") });
  const oldTitle = await createTitleAt(t, Date.parse("2026-01-10T12:00:00.000Z"), titleInput({ tenantId, costCenterId: idle.id }));
  const recent = await createTitleAt(t, Date.parse("2026-03-01T12:00:00.000Z"), titleInput({ tenantId, costCenterId: used.id }));
  // Pago e cancelado ficam fora da base: não mexem no último uso (§3 do plano).
  await createTitleAt(t, Date.parse("2026-03-05T12:00:00.000Z"), titleInput({ tenantId, costCenterId: idle.id, status: "cancelled" }));
  t.mock.timers.reset();

  const boundary = recent.createdAt.getTime() + 90 * DAY_MS;
  const atBoundary = await serviceAt(boundary).aggregateCostCenterUsage(actor(tenantId), {});
  const byId = new Map(atBoundary.items.map((item) => [item.id, item]));
  assert.equal(byId.get(used.id)?.lastUsedAt?.getTime(), recent.createdAt.getTime());
  assert.equal(byId.get(used.id)?.usedLast90Days, true, "exatamente 90 dias depois ainda conta como em uso");
  assert.equal(byId.get(idle.id)?.lastUsedAt?.getTime(), oldTitle.createdAt.getTime(), "o cancelado mais novo não conta como uso");
  assert.equal(byId.get(idle.id)?.usedLast90Days, false);
  assert.equal(byId.get(never.id)?.lastUsedAt, undefined);
  assert.equal(byId.get(never.id)?.usedLast90Days, false);
  assert.equal(byId.get(never.id)?.openTitleCount, 0);

  const afterBoundary = await serviceAt(boundary + 1).aggregateCostCenterUsage(actor(tenantId), {});
  assert.equal(afterBoundary.items.find((item) => item.id === used.id)?.usedLast90Days, false, "1 ms depois dos 90 dias deixa de contar");
});

test("T-A6 sugestão por fornecedor/cliente, desempate e isolamento; nunca grava sozinha", async (t) => {
  resetAll();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const centers = getMemoryCostCenterRepositoryForTests();
  const categories = getMemoryFinancialCategoryRepositoryForTests();
  const c1 = await centers.create({ tenantId: tenantA, name: "C1" });
  const c2 = await centers.create({ tenantId: tenantA, name: "C2" });
  const c3 = await centers.create({ tenantId: tenantA, name: "C3 homônimo" });
  const cInactive = await centers.create({ tenantId: tenantA, name: "C inativo", isActive: false });
  const cB = await centers.create({ tenantId: tenantB, name: "Centro do B" });
  const o1 = await categories.create({ tenantId: tenantA, kind: "ORIGEM", name: "O1" });
  const o2 = await categories.create({ tenantId: tenantA, kind: "ORIGEM", name: "O2" });
  const historico = await categories.create({ tenantId: tenantA, kind: "HISTORICO", name: "H1" });
  const oB = await categories.create({ tenantId: tenantB, kind: "ORIGEM", name: "Origem do B" });

  const party = randomUUID();
  const homonym = randomUUID();
  const forParty = (overrides: Partial<CreateFinancialTitleInput>) =>
    titleInput({ tenantId: tenantA, partyType: "supplier", partyId: party, partyName: "Auto Peças Silva", ...overrides });

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-02-01T12:00:00.000Z") });
  // Frequência empatada entre C1 e C2 (2 × 2): o uso mais recente decide (C2).
  await createTitleAt(t, Date.parse("2026-02-01T12:00:00.000Z"), forParty({ costCenterId: c1.id }));
  await createTitleAt(t, Date.parse("2026-02-02T12:00:00.000Z"), forParty({ costCenterId: c1.id }));
  await createTitleAt(t, Date.parse("2026-02-03T12:00:00.000Z"), forParty({ costCenterId: c2.id }));
  await createTitleAt(t, Date.parse("2026-02-04T12:00:00.000Z"), forParty({ costCenterId: c2.id }));
  // Origens empatadas em frequência E em uso recente: o menor id decide.
  await createTitleAt(t, Date.parse("2026-02-05T12:00:00.000Z"), forParty({ originCategoryId: o1.id }));
  await createTitleAt(t, Date.parse("2026-02-05T12:00:00.000Z"), forParty({ originCategoryId: o2.id }));
  // HISTÓRICO nunca é origem sugerida, ainda que o mais frequente; inativo também não volta como sugestão.
  for (let index = 0; index < 5; index += 1) {
    await createTitleAt(t, Date.parse("2026-02-06T12:00:00.000Z"), forParty({ originCategoryId: historico.id, costCenterId: cInactive.id }));
  }
  // Homônimo (mesmo nome, outra parte) e título sem vínculo de parte não contam.
  for (let index = 0; index < 5; index += 1) {
    await createTitleAt(t, Date.parse("2026-02-07T12:00:00.000Z"), forParty({ partyId: homonym, costCenterId: c3.id }));
    await createTitleAt(t, Date.parse("2026-02-07T12:00:00.000Z"), forParty({ partyId: undefined, costCenterId: c3.id }));
  }
  // Mesma parte em outro papel (cliente) não conta para o fornecedor.
  for (let index = 0; index < 5; index += 1) {
    await createTitleAt(t, Date.parse("2026-02-08T12:00:00.000Z"), forParty({ partyType: "customer", direction: "receivable", costCenterId: c3.id }));
  }
  // A mesma parte em OUTRA organização, com uso maior, não vaza para A.
  for (let index = 0; index < 5; index += 1) {
    await createTitleAt(
      t,
      Date.parse("2026-02-09T12:00:00.000Z"),
      titleInput({ tenantId: tenantB, partyType: "supplier", partyId: party, partyName: "Auto Peças Silva", costCenterId: cB.id, originCategoryId: oB.id }),
    );
  }
  t.mock.timers.reset();

  const titles = getMemoryFinancialTitleRepositoryForTests();
  const snapshotBefore = JSON.stringify((await titles.list({ tenantId: tenantA, includeDeleted: true, limit: 1000, offset: 0 })).items);

  const service = serviceAt(Date.parse("2026-03-01T12:00:00.000Z"));
  const suggestion = await service.suggestClassification(actor(tenantA), { party_type: "supplier", party_id: party });
  assert.deepEqual(suggestion.costCenter, { id: c2.id, name: "C2" });
  const expectedOrigin = [o1, o2].sort((left, right) => (left.id < right.id ? -1 : 1))[0]!;
  assert.deepEqual(suggestion.originCategory, { id: expectedOrigin.id, name: expectedOrigin.name });

  const again = await service.suggestClassification(actor(tenantA), { partyType: "supplier", partyId: party });
  assert.deepEqual(again, suggestion, "determinística: a mesma pergunta devolve a mesma resposta");

  const stranger = await service.suggestClassification(actor(tenantA), { party_type: "supplier", party_id: randomUUID() });
  assert.equal(stranger.costCenter, undefined);
  assert.equal(stranger.originCategory, undefined);

  const inB = await service.suggestClassification(actor(tenantB), { party_type: "supplier", party_id: party });
  assert.deepEqual(inB.costCenter, { id: cB.id, name: "Centro do B" });
  assert.deepEqual(inB.originCategory, { id: oB.id, name: "Origem do B" });

  await assert.rejects(
    () => service.suggestClassification(actor(tenantA), { party_type: "supplier", party_id: "nao-e-uuid" }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 400 && (error as { reason?: string }).reason === "invalid_uuid",
  );

  const snapshotAfter = JSON.stringify((await titles.list({ tenantId: tenantA, includeDeleted: true, limit: 1000, offset: 0 })).items);
  assert.equal(snapshotAfter, snapshotBefore, "a sugestão não grava nada nos títulos");
});

test("T-V823-M2 média exata arredonda dois centavos em três meses para um", async () => {
  resetAll();
  const tenantId = randomUUID();
  const centers = getMemoryCostCenterRepositoryForTests();
  const center = await centers.create({ tenantId, name: "Média" });
  await getMemoryFinancialTitleRepositoryForTests().create(
    titleInput({ tenantId, costCenterId: center.id, amount: 0.02, competencia: "2026-03" }),
  );

  const report = await serviceAt(Date.parse("2026-03-15T12:00:00Z")).aggregateCostCenterUsage(actor(tenantId), {});
  const item = report.items.find((row) => row.id === center.id);
  assert.deepEqual(item?.monthlySeries.map((point) => point.openAmountCents), ["0", "0", "2"]);
  assert.equal(item?.averageOpenAmountCents, "1", "dois centavos em três meses arredondam para um, sem float");
  assert.equal(typeof item?.averageOpenAmountCents, "string");
});

test("A8.1 rotas de agregação e sugestão: leitura do cadastro (200) e negação sem a chave (403), antes das rotas por id", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const manager = authHeaders(seed.tenantA, seed.managerA, "manager");
    const viewer = authHeaders(seed.tenantA, seed.viewerA, "viewer");
    const created = await requestJson(baseUrl, "/api/v1/cost-centers", { method: "POST", headers: manager, body: { name: "Oficina" } });
    assert.equal(created.status, 201);
    const origin = await requestJson(baseUrl, "/api/v1/financial-categories", { method: "POST", headers: manager, body: { name: "Guincho", kind: "ORIGEM" } });
    assert.equal(origin.status, 201);

    const centers = await requestJson(baseUrl, "/api/v1/cost-centers/usage?direction=payable", { headers: manager });
    assert.equal(centers.status, 200);
    assert.equal(centers.body.data.months.length, 3);
    const center = centers.body.data.items.find((item: { id: string }) => item.id === created.body.data.id);
    assert.deepEqual(Object.keys(center).sort(), [
      "averageOpenAmountCents",
      "id",
      "isActive",
      "isGlobal",
      "lastUsedAt",
      "monthlySeries",
      "name",
      "openAmountCents",
      "openTitleCount",
      "usedLast90Days",
    ]);
    assert.equal(center.openAmountCents, "0");
    assert.equal(center.lastUsedAt, null);
    assert.equal(JSON.stringify(centers.body).includes("tenant"), false, "o DTO não carrega organização");

    const origins = await requestJson(baseUrl, "/api/v1/financial-categories/origin-usage", { headers: manager });
    assert.equal(origins.status, 200);
    assert.ok(origins.body.data.items.some((item: { id: string }) => item.id === origin.body.data.id));

    const suggestion = await requestJson(baseUrl, `/api/v1/financial-categories/suggestion?party_type=supplier&party_id=${randomUUID()}`, {
      headers: manager,
    });
    assert.equal(suggestion.status, 200);
    assert.deepEqual(suggestion.body.data, { costCenter: null, originCategory: null });

    const missingParty = await requestJson(baseUrl, "/api/v1/financial-categories/suggestion?party_type=supplier", { headers: manager });
    assert.equal(missingParty.status, 400);

    for (const path of [
      "/api/v1/cost-centers/usage",
      "/api/v1/financial-categories/origin-usage",
      `/api/v1/financial-categories/suggestion?party_type=supplier&party_id=${randomUUID()}`,
    ]) {
      const denied = await requestJson(baseUrl, path, { headers: viewer });
      assert.equal(denied.status, 403, `${path} sem a chave de leitura`);
    }
  });
});

type SeedData = { readonly tenantA: Tenant; readonly managerA: User; readonly viewerA: User };
type ApiContext = { readonly baseUrl: string; readonly seed: SeedData };

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Tenant Uso A", modules: ["dashboard"] });
  const managerA = core.createUser({ tenantId: tenantA.id, name: "Manager A", email: "uso-manager-a@example.com", roles: ["manager"] });
  const viewerA = core.createUser({ tenantId: tenantA.id, name: "Viewer A", email: "uso-viewer-a@example.com", roles: ["viewer"] });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed: { tenantA, managerA, viewerA } });
  } finally {
    await closeServer(server);
    resetAll();
  }
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function requestJson(baseUrl: string, path: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
