// B-LEG-M03-03b — T-13, T-19 e T-20 do plano v3 (§9), mais A-14 e A-32 da 03b, pelas ROTAS reais em memória
// (`createApp`, cabeçalhos de desenvolvimento). O lançamento COM item do catálogo:
//   - o unitário vem da tarifa resolvida no servidor e o `unitAmount` do corpo é recusado fora de AMOUNT (R-3, M-19);
//   - sem tarifa, sem modalidade e diária pela rota recusam (422), sem gravar nada;
//   - franquia (R-1) e teto (R-2) chegam do catálogo do serviço; o teto conta o lançado e não pago;
//   - o lançamento SEM item responde como antes (A-14): os campos de hoje iguais, os de proveniência nulos;
//   - os portões são `charging:create` + `screen:impound_charges`, papel a papel, gerados do catálogo (T-19);
//   - tarifa reajustada depois não mexe na linha lançada; um ajuste com sinal fecha o total (T-20).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";

const CREATE = "charging:create";
const READ = "charging:read";
const PROJECT = "charging:project";
const SCREEN = "screen:impound_charges";
const ALL = [CREATE, READ, PROJECT, SCREEN];

type Mode = "DAILY" | "DISTANCE" | "HOURLY" | "UNIT" | "AMOUNT";

// ── T-13 — unitário do servidor, recusas e proveniência ────────────────────────────────────────────────────────
test("T-13/A-13 (R-3): com item, o unitário vem da tarifa; franquia do catálogo desconta; a linha guarda a proveniência", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const km = await api.addItem(api.tenantA, { mode: "DISTANCE", unitPrice: 2.5, freeAllowance: 10 });
    const created = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: km, informedQuantity: "30.00" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const line = created.body.data;
    assert.equal(line.unitAmount, "2.50", "o unitário é o da tarifa");
    assert.equal(line.quantity, "20.00", "30 km com franquia de 10 cobra 20");
    assert.equal(line.totalAmount, "50.00");
    assert.equal(line.serviceCatalogId, km);
    assert.equal(line.billingMode, "DISTANCE");
    assert.equal(line.informedQuantity, "30.00");
    assert.equal(line.franchiseApplied, "10.00");
    assert.equal(line.capApplied, "0.00");
    assert.equal(line.capReached, false);
  });
});

test("T-M03-10-03: o mesmo serviço usa a tarifa vigente na entrada e aplica franquia antes do teto", async () => {
  await withChargeApi(async (api) => {
    const item = await api.addItem(api.tenantA, {
      mode: "DISTANCE",
      unitPrice: 2.50,
      freeAllowance: 10,
      quantityCap: 15,
      validFrom: new Date("2026-11-01T00:00:00.000Z"),
      validTo: new Date("2026-11-30T23:59:59.000Z"),
    });
    const before = await api.openProcess(api.tenantA, { t0: new Date("2026-10-31T12:00:00.000Z") });
    const during = await api.openProcess(api.tenantA, { t0: new Date("2026-11-15T12:00:00.000Z") });
    const after = await api.openProcess(api.tenantA, { t0: new Date("2026-12-01T12:00:00.000Z") });
    const draft = { kind: "ADDITIONAL", serviceCatalogId: item, informedQuantity: "30.00" };

    for (const processId of [before, after]) {
      const refused = await api.post(api.tenantA, processId, draft);
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      assert.equal(refused.body.error.reason, "no_current_tariff");
      assert.equal((await api.list(api.tenantA, processId)).length, 0);
    }

    const accepted = await api.post(api.tenantA, during, draft);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    const { serviceCatalogId, billingMode, informedQuantity, franchiseApplied, capApplied, capReached, quantity, unitAmount, totalAmount } = accepted.body.data;
    assert.deepEqual(
      { serviceCatalogId, billingMode, informedQuantity, franchiseApplied, capApplied, capReached, quantity, unitAmount, totalAmount },
      {
        serviceCatalogId: item,
        billingMode: "DISTANCE",
        informedQuantity: "30.00",
        franchiseApplied: "10.00",
        capApplied: "5.00",
        capReached: true,
        quantity: "15.00",
        unitAmount: "2.50",
        totalAmount: "37.50",
      },
    );
  });
});

test("T-M03-10-03-EXEMPLO: detalhe da tarifa compara o mesmo item sem abrir um processo", async () => {
  await withChargeApi(async (api) => {
    const tenant = api.tenantA;
    const item = await api.addItem(tenant, { mode: "DISTANCE", unitPrice: 2.5, freeAllowance: 10, quantityCap: 15 });
    const url = `/api/v1/tariffs/${api.tariffIdOf(item)}`;
    const readHeaders = headers(tenant, ["tariffs:read", "service_catalog:read", "screen:billing_catalog"]);

    const plain = await requestJson(api.baseUrl, url, { headers: readHeaders });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(Object.hasOwn(plain.body.data, "example"), false);

    const first = await requestJson(api.baseUrl, `${url}?example_quantity=12`, { headers: readHeaders });
    const second = await requestJson(api.baseUrl, `${url}?example_quantity=30`, { headers: readHeaders });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual([first.body.data.example, second.body.data.example], [
      { informedQuantity: "12.00", chargedQuantity: "2.00", franchiseApplied: "10.00", capApplied: "0.00", capReached: false, unitAmount: "2.50", totalAmount: "5.00" },
      { informedQuantity: "30.00", chargedQuantity: "15.00", franchiseApplied: "10.00", capApplied: "5.00", capReached: true, unitAmount: "2.50", totalAmount: "37.50" },
    ]);

    const invalid = await requestJson(api.baseUrl, `${url}?example_quantity=1&example_quantity=30`, { headers: readHeaders });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_quantity");

    const manual = await api.addItem(tenant, { mode: "AMOUNT", unitPrice: 99 });
    const manualUrl = `/api/v1/tariffs/${api.tariffIdOf(manual)}?example_quantity=1`;
    const noExample = await requestJson(api.baseUrl, manualUrl, { headers: readHeaders });
    assert.equal(noExample.status, 200, JSON.stringify(noExample.body));
    assert.equal(noExample.body.data.example, null);
  });
});

test("T-M03-10-03-EXEMPLO-PERMISSAO: sem service_catalog:read, a prévia recusa e o GET simples segue 200", async () => {
  await withChargeApi(async (api) => {
    const tenant = api.tenantA;
    const item = await api.addItem(tenant, { mode: "DISTANCE", unitPrice: 2.5, freeAllowance: 10, quantityCap: 15 });
    const url = `/api/v1/tariffs/${api.tariffIdOf(item)}`;
    const semCatalogo = headers(tenant, ["tariffs:read", "screen:billing_catalog"]);

    // (a) com a prévia (example_quantity), a permissão adicional service_catalog:read é exigida e negada, sem valor na resposta.
    const preview = await requestJson(api.baseUrl, `${url}?example_quantity=12`, { headers: semCatalogo });
    assert.equal(preview.status, 403, JSON.stringify(preview.body));
    assert.equal(preview.body.error.reason, "permission_required");
    assert.equal(Object.hasOwn(preview.body, "data"), false, "a recusa não entrega valor");

    // (b) o GET simples, sem prévia, segue aberto para a mesma pessoa: continua recebendo a tarifa.
    const plain = await requestJson(api.baseUrl, url, { headers: semCatalogo });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(typeof plain.body.data.id, "string", "a tarifa chega no GET simples");
    assert.equal(Object.hasOwn(plain.body.data, "example"), false);
  });
});

test("T-13/M-19 (R-3): unitAmount no corpo fora de AMOUNT → 422 unit_amount_not_allowed, nada gravado", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    for (const mode of ["DISTANCE", "HOURLY", "UNIT"] as const) {
      const item = await api.addItem(api.tenantA, { mode, unitPrice: 7 });
      const refused = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: item, informedQuantity: "1.00", unitAmount: "0.01" });
      assert.equal(refused.status, 422, `${mode}: ${JSON.stringify(refused.body)}`);
      assert.equal(refused.body.error.reason, "unit_amount_not_allowed", mode);
    }
    assert.equal((await api.list(api.tenantA, processId)).length, 0, "nenhuma linha gravada");
  });
});

test("T-13/A-13 (R-3): AMOUNT lança 1 × o valor digitado e ignora a franquia; UNIT sem quantidade lança 1", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const amount = await api.addItem(api.tenantA, { mode: "AMOUNT", unitPrice: 999, freeAllowance: 5 });
    const byValue = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: amount, unitAmount: "123.45", informedQuantity: "7.00" });
    assert.equal(byValue.status, 201, JSON.stringify(byValue.body));
    assert.deepEqual(
      [byValue.body.data.quantity, byValue.body.data.unitAmount, byValue.body.data.totalAmount, byValue.body.data.franchiseApplied],
      ["1.00", "123.45", "123.45", "0.00"],
    );
    const unit = await api.addItem(api.tenantA, { mode: "UNIT", unitPrice: 40, freeAllowance: 3 });
    const one = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: unit });
    assert.equal(one.status, 201, JSON.stringify(one.body));
    assert.deepEqual([one.body.data.quantity, one.body.data.totalAmount, one.body.data.franchiseApplied], ["1.00", "40.00", "0.00"]);
  });
});

test("T-13/A-13 (R-3): meio centavo para cima pela rota — 0,15 km × R$ 0,30 = R$ 0,05", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const km = await api.addItem(api.tenantA, { mode: "DISTANCE", unitPrice: 0.3 });
    const created = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: km, informedQuantity: "0.15" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.totalAmount, "0.05");
  });
});

test("T-13 (R-3): sem tarifa, serviço inexistente ou de outra organização → 422 no_current_tariff; nada gravado", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const semTarifa = await api.addCatalogOnly(api.tenantA, {});
    const deOutra = await api.addItem(api.tenantB, { mode: "UNIT", unitPrice: 10 });
    for (const serviceCatalogId of [semTarifa, randomUUID(), deOutra]) {
      const refused = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId, informedQuantity: "1.00" });
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      assert.equal(refused.body.error.reason, "no_current_tariff");
    }
    assert.equal((await api.list(api.tenantA, processId)).length, 0);
  });
});

test("T-13 (R-3): tarifa sem modalidade → 422 billing_mode_unset; tarifa de diária → 422 daily_is_engine_only", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const semModo = await api.addItem(api.tenantA, { mode: undefined, unitPrice: 10 });
    const unset = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: semModo, informedQuantity: "1.00" });
    assert.equal(unset.status, 422, JSON.stringify(unset.body));
    assert.equal(unset.body.error.reason, "billing_mode_unset");
    const diaria = await api.addItem(api.tenantA, { mode: "DAILY", unitPrice: 30 });
    const engine = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: diaria, informedQuantity: "1.00" });
    assert.equal(engine.status, 422, JSON.stringify(engine.body));
    assert.equal(engine.body.error.reason, "daily_is_engine_only");
    assert.equal((await api.list(api.tenantA, processId)).length, 0);
  });
});

test("T-13: item com kind ADJUSTMENT → 400 invalid_kind; segunda REMOVAL → 409 removal_already_charged", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const remocao = await api.addItem(api.tenantA, { mode: "UNIT", unitPrice: 150 });
    const adjustment = await api.post(api.tenantA, processId, { kind: "ADJUSTMENT", serviceCatalogId: remocao });
    assert.equal(adjustment.status, 400, JSON.stringify(adjustment.body));
    assert.equal(adjustment.body.error.reason, "invalid_kind");
    const first = await api.post(api.tenantA, processId, { kind: "REMOVAL", serviceCatalogId: remocao });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const second = await api.post(api.tenantA, processId, { kind: "REMOVAL", serviceCatalogId: remocao });
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.equal(second.body.error.reason, "removal_already_charged");
  });
});

test("T-13/A-11 (R-2): teto 5 pela rota — 2, 2, 1 e depois 0; o lançado e não pago conta; nunca recusa", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const item = await api.addItem(api.tenantA, { mode: "UNIT", unitPrice: 10, quantityCap: 5 });
    const charged: string[] = [];
    const reached: boolean[] = [];
    for (let i = 0; i < 4; i += 1) {
      const created = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: item, informedQuantity: "2.00" });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      charged.push(created.body.data.quantity);
      reached.push(created.body.data.capReached);
    }
    assert.deepEqual(charged, ["2.00", "2.00", "1.00", "0.00"], "nenhuma linha foi quitada: a base é o lançado");
    assert.deepEqual(reached, [false, false, true, true]);
    const lines = await api.list(api.tenantA, processId);
    assert.equal(lines.reduce((acc: number, line: any) => acc + Number(line.quantity), 0), 5, "a soma cobrada é o teto");
  });
});

// ── A-14 — lançamento sem item: resposta como antes ────────────────────────────────────────────────────────────
test("A-14: lançamento manual sem item responde como antes — mesmos valores, proveniência nula", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const created = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", quantity: "2", unit_amount: "10.50", description: "Lavagem" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const line = created.body.data;
    assert.deepEqual(
      [line.kind, line.quantity, line.unitAmount, line.totalAmount, line.currency, line.description],
      ["ADDITIONAL", "2.00", "10.50", "21.00", "BRL", "Lavagem"],
    );
    for (const field of ["serviceCatalogId", "billingMode", "informedQuantity", "franchiseApplied", "capApplied", "capReached"]) {
      assert.equal(line[field], null, field);
    }
    // multiplyMoney (manual) usa a MESMA conta inteira: 0,15 × 0,30 = 0,05.
    const halfCent = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", quantity: "0.15", unit_amount: "0.30" });
    assert.equal(halfCent.body.data.totalAmount, "0.05");
  });
});

// ── T-19 — matriz de papéis do catálogo ────────────────────────────────────────────────────────────────────────
test("T-19/A-32: matriz de papéis do catálogo no POST …/charges — 201 só com charging:create e a tela", async () => {
  const { DEFAULT_ROLES, ROLE_PERMISSIONS, isTenantAssignableRole } = await import("../src/modules/core-saas/permissions/catalog.js");
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const item = await api.addItem(api.tenantA, { mode: "UNIT", unitPrice: 10 });
    const allowed: string[] = [];
    const denied: string[] = [];
    for (const role of DEFAULT_ROLES.filter((candidate) => isTenantAssignableRole(candidate))) {
      const grants = new Set<string>((ROLE_PERMISSIONS as Record<string, readonly string[]>)[role] ?? []);
      const expected = grants.has(CREATE) && grants.has(SCREEN);
      const response = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: item }, { role });
      if (expected) {
        assert.equal(response.status, 201, `${role}: ${JSON.stringify(response.body)}`);
        allowed.push(role);
      } else {
        assert.equal(response.status, 403, `${role}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.error.reason, "permission_required", role);
        denied.push(role);
      }
    }
    assert.ok(allowed.includes("manager") && allowed.includes("tenant_admin"), allowed.join(","));
    assert.ok(denied.includes("operator") && denied.includes("viewer"), denied.join(","));
  });
});

test("T-19/A-32: sem a permissão da tela → 403; processo de outra organização → 404 process_not_found, nada gravado", async () => {
  await withChargeApi(async (api) => {
    const processA = await api.openProcess(api.tenantA);
    const itemA = await api.addItem(api.tenantA, { mode: "UNIT", unitPrice: 10 });
    const noScreen = await api.post(api.tenantA, processA, { kind: "ADDITIONAL", serviceCatalogId: itemA }, { permissions: [CREATE, READ] });
    assert.equal(noScreen.status, 403, JSON.stringify(noScreen.body));
    const noCreate = await api.post(api.tenantA, processA, { kind: "ADDITIONAL", serviceCatalogId: itemA }, { permissions: [READ, SCREEN] });
    assert.equal(noCreate.status, 403, JSON.stringify(noCreate.body));

    const processB = await api.openProcess(api.tenantB);
    const cross = await api.post(api.tenantA, processB, { kind: "ADDITIONAL", serviceCatalogId: itemA });
    assert.equal(cross.status, 404, JSON.stringify(cross.body));
    assert.equal(cross.body.error.reason, "process_not_found");
    assert.equal((await api.list(api.tenantB, processB)).length, 0, "o processo da B segue sem linha");
    assert.equal((await api.list(api.tenantA, processA)).length, 0, "os 403 não gravaram nada");
  });
});

// ── T-20 — reajuste e ajuste ───────────────────────────────────────────────────────────────────────────────────
test("T-M02-14-02: lançamento com item e ADJUSTMENT sem vistoria de recepção", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA);
    const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
    const intake = await getMemoryImpoundRepositoryForTests().getIntakeState(api.tenantA.id, processId);
    assert.equal(intake?.inspection, undefined, "a recepção começa sem vistoria");
    const km = await api.addItem(api.tenantA, { mode: "DISTANCE", unitPrice: 2 });
    const created = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: km, informedQuantity: "30.00" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.totalAmount, "60.00");

    await api.reajust(api.tenantA, km, 5);
    const [line] = await api.list(api.tenantA, processId);
    assert.deepEqual([line.unitAmount, line.totalAmount], ["2.00", "60.00"], "a linha lançada não muda com o reajuste");
    const after = await api.post(api.tenantA, processId, { kind: "ADDITIONAL", serviceCatalogId: km, informedQuantity: "1.00" });
    assert.equal(after.body.data.unitAmount, "5.00", "o reajuste vale para o próximo lançamento");

    const adjustment = await api.post(api.tenantA, processId, {
      kind: "ADJUSTMENT",
      quantity: "1",
      unit_amount: "10.00",
      total_amount: "-10.00",
      adjustment_of_charge_id: created.body.data.id,
    });
    assert.equal(adjustment.status, 201, JSON.stringify(adjustment.body));
    const statement = await api.statement(api.tenantA, processId);
    assert.equal(statement.status, 200, JSON.stringify(statement.body));
    assert.equal(statement.body.total, "55.00", "60 + 5 − 10");
    assert.equal(statement.body.balance, "55.00", "o saldo fecha no mesmo total");
    assert.equal((await getMemoryImpoundRepositoryForTests().getIntakeState(api.tenantA.id, processId))?.inspection, undefined);
  });
});

// ── A-15 (memória) — a diária nova grava o item e a modalidade ────────────────────────────────────────────────
test("A-15: a diária que o motor lança grava o serviço de diária e a modalidade DAILY; quantidade 1", async () => {
  await withChargeApi(async (api) => {
    const t0 = new Date(Date.now() - 3 * 86_400_000 - 3_600_000);
    const processId = await api.openProcess(api.tenantA, { t0, dailyTariff: 30 });
    const { createMemoryChargeService } = await import("../src/modules/charging/charge.service.js");
    const result = await createMemoryChargeService().accrueProcess(api.tenantA.id, processId, new Date());
    assert.equal(result.accrued, 3);
    const lines = await api.list(api.tenantA, processId);
    const dailies = lines.filter((line: any) => line.kind === "DAILY");
    assert.equal(dailies.length, 3);
    for (const daily of dailies) {
      assert.equal(daily.serviceCatalogId, api.dailyServiceOf(processId));
      assert.equal(daily.billingMode, "DAILY");
      assert.equal(daily.quantity, "1.00");
    }
  });
});

// ---------- harness (molde de tests/charging-date-profile-routes.test.ts) ----------

type ItemSpec = {
  readonly mode: Mode | undefined;
  readonly unitPrice: number;
  readonly validFrom?: Date;
  readonly validTo?: Date;
  readonly freeAllowance?: number;
  readonly quantityCap?: number;
};

type ChargeApi = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  openProcess(tenant: Tenant, options?: { t0?: Date; dailyTariff?: number }): Promise<string>;
  dailyServiceOf(processId: string): string;
  tariffIdOf(serviceCatalogId: string): string;
  addItem(tenant: Tenant, spec: ItemSpec): Promise<string>;
  addCatalogOnly(tenant: Tenant, spec: { freeAllowance?: number; quantityCap?: number }): Promise<string>;
  reajust(tenant: Tenant, serviceCatalogId: string, unitPrice: number): Promise<void>;
  post(tenant: Tenant, processId: string, body: Record<string, unknown>, as?: { role?: string; permissions?: readonly string[] }): Promise<{ status: number; body: any }>;
  list(tenant: Tenant, processId: string): Promise<any[]>;
  statement(tenant: Tenant, processId: string, query?: string): Promise<{ status: number; body: any }>;
};

async function withChargeApi(callback: (api: ChargeApi) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    impoundModule,
    chargeModule,
    catalogModule,
    tariffModule,
    priceModule,
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
  ]);
  const resetAll = () => {
    impoundModule.resetImpoundRuntimeForTests();
    chargeModule.resetChargeRuntimeForTests();
    catalogModule.resetServiceCatalogRuntimeForTests();
    tariffModule.resetTariffRuntimeForTests();
    priceModule.resetPriceTableRuntimeForTests();
  };
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização M03 03b A", modules: ["dashboard"] });
  const tenantB = core.createTenant({ name: "Organização M03 03b B", modules: ["dashboard"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const priceTables = new Map<string, string>();
  const dailyServices = new Map<string, string>();
  const tariffs = new Map<string, string>();

  async function priceTableOf(tenantId: string): Promise<string> {
    const existing = priceTables.get(tenantId);
    if (existing) return existing;
    const table = await priceModule.getMemoryPriceTableRepositoryForTests().create({
      tenantId,
      name: `Tabela ${randomUUID().slice(0, 6)}`,
      currency: "BRL",
      version: 1,
      status: "published",
    });
    priceTables.set(tenantId, table.id);
    return table.id;
  }

  async function addCatalogOnly(tenant: Tenant, spec: { freeAllowance?: number; quantityCap?: number }): Promise<string> {
    const service = await catalogModule.getMemoryServiceCatalogRepositoryForTests().create({
      tenantId: tenant.id,
      name: `Serviço ${randomUUID().slice(0, 8)}`,
      requiresDestination: false,
      status: "active",
      ...(spec.freeAllowance === undefined ? {} : { freeAllowance: spec.freeAllowance }),
      ...(spec.quantityCap === undefined ? {} : { quantityCap: spec.quantityCap }),
    });
    return service.id;
  }

  async function addItem(tenant: Tenant, spec: ItemSpec): Promise<string> {
    const serviceCatalogId = await addCatalogOnly(tenant, spec);
    const tariff = await tariffModule.getMemoryTariffRepositoryForTests().create({
      tenantId: tenant.id,
      priceTableId: await priceTableOf(tenant.id),
      serviceCatalogId,
      name: "Tarifa",
      unitPrice: spec.unitPrice,
      currency: "BRL",
      origin: "test",
      status: "active",
      ...(spec.mode === undefined ? {} : { billingMode: spec.mode }),
      ...(spec.validFrom === undefined ? {} : { validFrom: spec.validFrom }),
      ...(spec.validTo === undefined ? {} : { validTo: spec.validTo }),
    });
    tariffs.set(serviceCatalogId, tariff.id);
    return serviceCatalogId;
  }

  const api: ChargeApi = {
    baseUrl: "",
    tenantA,
    tenantB,
    async openProcess(tenant, options = {}) {
      const impound = impoundModule.getMemoryImpoundRepositoryForTests();
      const t0 = options.t0 ?? new Date(Date.now() - 3_600_000);
      const profileId = randomUUID();
      const process = await impound.openFromRemovalAtomic({
        tenantId: tenant.id,
        serviceOrderId: randomUUID(),
        profileId,
        originAuthority: "Autoridade solicitante",
        unidentifiedReason: "Aguardando vistoria de recepção",
        completedAt: t0,
        actorId: undefined,
      });
      await impound.applyTransition({
        tenantId: tenant.id,
        processId: process.id,
        expectedFrom: "IN_REMOVAL",
        to: "RECEPTION",
        setEnteredAt: true,
        setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
      });
      const dailyServiceCatalogId =
        options.dailyTariff === undefined ? randomUUID() : await addItem(tenant, { mode: "DAILY", unitPrice: options.dailyTariff });
      dailyServices.set(process.id, dailyServiceCatalogId);
      const charges = chargeModule.getMemoryChargeRepositoryForTests();
      charges.setProfileForTests(tenant.id, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
      charges.setTimezoneForTests(tenant.id, process.id, "America/Sao_Paulo");
      return process.id;
    },
    dailyServiceOf(processId) {
      return dailyServices.get(processId) as string;
    },
    tariffIdOf(serviceCatalogId) {
      const tariffId = tariffs.get(serviceCatalogId);
      assert.ok(tariffId);
      return tariffId;
    },
    addItem,
    addCatalogOnly,
    async reajust(tenant, serviceCatalogId, unitPrice) {
      const tariffId = tariffs.get(serviceCatalogId) as string;
      const updated = await tariffModule.getMemoryTariffRepositoryForTests().update({ tenantId: tenant.id, tariffId, unitPrice });
      assert.equal(updated?.unitPrice, unitPrice);
    },
    async post(tenant, processId, body, as = {}) {
      return requestJson(this.baseUrl, `/api/v1/impound-processes/${processId}/charges`, {
        method: "POST",
        headers: headers(tenant, as.permissions ?? ALL, as.role),
        body,
      });
    },
    async list(tenant, processId) {
      const response = await requestJson(this.baseUrl, `/api/v1/impound-processes/${processId}/charges`, { headers: headers(tenant, ALL) });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.items as any[];
    },
    async statement(tenant, processId, query = "") {
      return requestJson(this.baseUrl, `/api/v1/impound-processes/${processId}/charges/statement${query}`, { headers: headers(tenant, ALL) });
    },
  };

  try {
    (api as { baseUrl: string }).baseUrl = await getBaseUrl(server);
    await callback(api);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetAll();
  }
}

function headers(tenant: Tenant, permissions: readonly string[], role = "tenant_admin"): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": randomUUID(),
    "x-role": role,
    "x-permissions": permissions.join(","),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as any) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}
