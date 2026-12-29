// B-LEG-M03-03b — T-18 do plano v3 (§9), mais A-17 e A-32 da 03b, pela ROTA real em memória: a simulação da retirada
// (`GET …/charges/statement?asOf=YYYY-MM-DD`, R-9) exige um TERCEIRO portão, `charging:project`, só quando a query traz
// `asOf` (presente, mesmo vazia). Sem `asOf`, os portões e a resposta de hoje (as linhas simuladas vêm nulas).
//   - com `asOf` e sem `charging:project` → 403 (M-18 remove o portão e este caso fica vermelho);
//   - com o portão → 200 com as diárias simuladas, nada gravado;
//   - data passada NA DATA LOCAL DO PÁTIO → 422 `as_of_in_past`; formato inválido → 400 `invalid_date`;
//   - processo de outra organização → 404 `process_not_found`, com e sem `asOf`;
//   - matriz de papéis gerada do catálogo: 200 só com `charging:read` + tela + `charging:project`.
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

const SP_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });
// Data local do pátio (São Paulo) deslocada em dias a partir de AGORA.
function spDate(days: number): string {
  return SP_DATE.format(new Date(Date.now() + days * 86_400_000));
}

test("T-18/M-18 (R-9): com asOf e sem charging:project → 403 permission_required; asOf vazio também exige o portão", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA, { dailyTariff: 30 });
    for (const query of [`?asOf=${spDate(3)}`, "?asOf="]) {
      const refused = await api.statementAs(api.tenantA, processId, query, [READ, SCREEN]);
      assert.equal(refused.status, 403, `${query}: ${JSON.stringify(refused.body)}`);
      assert.equal(refused.body.error.reason, "permission_required", query);
    }
  });
});

test("T-18/A-17 (R-9): com o portão → 200 com as diárias simuladas da tarifa da entrada; nada gravado", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA, { dailyTariff: 30 });
    const before = (await api.list(api.tenantA, processId)).length;
    const simulated = await api.statementAs(api.tenantA, processId, `?asOf=${spDate(3)}`, [READ, SCREEN, PROJECT]);
    assert.equal(simulated.status, 200, JSON.stringify(simulated.body));
    const body = simulated.body;
    assert.equal(body.asOfSource, "requested");
    assert.equal(body.projectedLines.length, 3, "entrada há 1 h; 3 dias depois, 3 diárias devidas e nenhuma lançada");
    for (const line of body.projectedLines) {
      assert.deepEqual([line.kind, line.quantity, line.unitAmount, line.totalAmount, line.projected], ["DAILY", "1.00", "30.00", "30.00", true]);
      assert.equal(line.id, undefined, "linha simulada não tem id");
    }
    assert.equal(body.projectedTotal, "90.00");
    assert.equal(body.projectedBalance, "90.00");
    assert.equal(body.projectionBlocked, null);
    assert.deepEqual(body.lines, [], "lines segue só o ledger");
    assert.equal((await api.list(api.tenantA, processId)).length, before, "a simulação não grava");
  });
});

test("T-M03-10-04 · guia combina diárias, franquia em km, teto e tarifa histórica", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-29T03:10:00.000Z") });
  await withChargeApi(async (api) => {
    const tenant = api.tenantA;
    const entry = new Date("2026-12-29T02:30:00.000Z"); // 28/12, 23:30 no pátio.
    const sameDay = new Date("2026-12-29T03:00:00.000Z");
    const midnight = await api.openProcess(tenant, { t0: entry, dailyTariff: 30, dateRule: "midnight" });
    const overnight = await api.openProcess(tenant, { t0: entry, dailyTariff: 30, dateRule: "overnight" });
    const minimum = await api.openProcess(tenant, { t0: sameDay, dailyTariff: 30, dateRule: "standard" });
    const km = await api.addItem(tenant, { mode: "DISTANCE", unitPrice: 2.5, freeAllowance: 10, quantityCap: 12 });

    const first = await api.post(tenant, midnight, { kind: "ADDITIONAL", serviceCatalogId: km, informedQuantity: "15.00" });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.capReached, false);
    await api.reajust(tenant, km, 5);
    const second = await api.post(tenant, midnight, { kind: "ADDITIONAL", serviceCatalogId: km, informedQuantity: "25.00" });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal(second.body.data.capReached, true);

    const query = "?asOf=2026-12-29";
    const guide = await api.statement(tenant, midnight, query);
    assert.equal(guide.status, 200, JSON.stringify(guide.body));
    assert.equal(guide.body.processId, midnight);
    assert.equal(guide.body.asOfSource, "requested");
    const lineTerms = ({ serviceCatalogId, billingMode, informedQuantity, franchiseApplied, capApplied, capReached, quantity, unitAmount, totalAmount }: Record<string, unknown>) =>
      ({ serviceCatalogId, billingMode, informedQuantity, franchiseApplied, capApplied, capReached, quantity, unitAmount, totalAmount });
    const linesById = new Map(guide.body.lines.map((line: { id: string }) => [line.id, lineTerms(line)]));
    assert.equal(linesById.size, 2);
    assert.deepEqual(linesById.get(first.body.data.id), {
      serviceCatalogId: km, billingMode: "DISTANCE", informedQuantity: "15.00", franchiseApplied: "10.00",
      capApplied: "0.00", capReached: null, quantity: "5.00", unitAmount: "2.50", totalAmount: "12.50",
    });
    assert.deepEqual(linesById.get(second.body.data.id), {
      serviceCatalogId: km, billingMode: "DISTANCE", informedQuantity: "25.00", franchiseApplied: "10.00",
      capApplied: "8.00", capReached: null, quantity: "7.00", unitAmount: "5.00", totalAmount: "35.00",
    });
    assert.deepEqual(guide.body.projectedLines.map((line: Record<string, unknown>) => [line.kind, line.refDate, line.totalAmount]), [
      ["DAILY", "2026-12-28", "30.00"],
      ["DAILY", "2026-12-29", "30.00"],
    ]);
    assert.deepEqual(
      [guide.body.total, guide.body.paidTotal, guide.body.balance, guide.body.projectedTotal, guide.body.projectedBalance],
      ["47.50", "0.00", "47.50", "60.00", "107.50"],
    );

    for (const processId of [overnight, minimum]) {
      const response = await api.statement(tenant, processId, query);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.cap.nDue, 1);
      assert.equal(response.body.projectedLines.length, 1);
      assert.equal(response.body.projectedBalance, "30.00");
    }
    assert.equal((await api.list(tenant, midnight)).length, 2, "simular a guia não lança diárias");
  });
});

test("T-18 (R-9): sem asOf, comportamento de hoje — sem charging:project dá 200 e as linhas simuladas vêm nulas", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA, { dailyTariff: 30 });
    const today = await api.statementAs(api.tenantA, processId, "", [READ, SCREEN]);
    assert.equal(today.status, 200, JSON.stringify(today.body));
    assert.equal(today.body.asOfSource, "now");
    assert.equal(today.body.projectedLines, null);
    assert.equal(today.body.projectedTotal, null);
    assert.equal(today.body.projectedBalance, null);
    assert.equal(today.body.projectionBlocked, null);
    assert.deepEqual([today.body.total, today.body.paidTotal, today.body.balance], ["0.00", "0.00", "0.00"]);
  });
});

test("T-18 (R-9): data passada na data LOCAL do pátio → 422 as_of_in_past; hoje passa; formato inválido → 400 invalid_date", async () => {
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA, { dailyTariff: 30 });
    const past = await api.statementAs(api.tenantA, processId, `?asOf=${spDate(-1)}`, ALL);
    assert.equal(past.status, 422, JSON.stringify(past.body));
    assert.equal(past.body.error.reason, "as_of_in_past");
    const today = await api.statementAs(api.tenantA, processId, `?asOf=${spDate(0)}`, ALL);
    assert.equal(today.status, 200, JSON.stringify(today.body));
    assert.equal(today.body.asOfSource, "requested");
    for (const bad of ["2026-02-30", "amanha", "2026-1-05", ""]) {
      const invalid = await api.statementAs(api.tenantA, processId, `?asOf=${encodeURIComponent(bad)}`, ALL);
      assert.equal(invalid.status, 400, `${bad}: ${JSON.stringify(invalid.body)}`);
      assert.equal(invalid.body.error.reason, "invalid_date", bad);
    }
    const repeated = await api.statementAs(api.tenantA, processId, `?asOf=${spDate(1)}&asOf=${spDate(2)}`, ALL);
    assert.equal(repeated.status, 400, "asOf repetido não escolhe um dos dois");
  });
});

test("T-18/A-32: processo de outra organização → 404 process_not_found, com e sem asOf", async () => {
  await withChargeApi(async (api) => {
    const processB = await api.openProcess(api.tenantB, { dailyTariff: 30 });
    for (const query of ["", `?asOf=${spDate(2)}`]) {
      const cross = await api.statementAs(api.tenantA, processB, query, ALL);
      assert.equal(cross.status, 404, `${query}: ${JSON.stringify(cross.body)}`);
      assert.equal(cross.body.error.reason, "process_not_found");
    }
  });
});

test("T-18/A-32: matriz de papéis do catálogo na simulação — 200 só com leitura, tela e charging:project", async () => {
  const { DEFAULT_ROLES, ROLE_PERMISSIONS, isTenantAssignableRole } = await import("../src/modules/core-saas/permissions/catalog.js");
  await withChargeApi(async (api) => {
    const processId = await api.openProcess(api.tenantA, { dailyTariff: 30 });
    const allowed: string[] = [];
    for (const role of DEFAULT_ROLES.filter((candidate) => isTenantAssignableRole(candidate))) {
      const grants = new Set<string>((ROLE_PERMISSIONS as Record<string, readonly string[]>)[role] ?? []);
      const expected = grants.has(READ) && grants.has(SCREEN) && grants.has(PROJECT);
      const response = await api.statementAs(api.tenantA, processId, `?asOf=${spDate(1)}`, ALL, role);
      assert.equal(response.status, expected ? 200 : 403, `${role}: ${JSON.stringify(response.body)}`);
      if (expected) allowed.push(role);
    }
    assert.ok(allowed.includes("manager"), allowed.join(","));
    assert.ok(!allowed.includes("operator") && !allowed.includes("viewer"), allowed.join(","));
  });
});

// ---------- harness (molde de tests/charging-date-profile-routes.test.ts) ----------

type ItemSpec = {
  readonly mode: Mode | undefined;
  readonly unitPrice: number;
  readonly freeAllowance?: number;
  readonly quantityCap?: number;
};

type OpenProcessOptions = {
  readonly t0?: Date;
  readonly dailyTariff?: number;
  readonly dateRule?: "standard" | "midnight" | "overnight";
};

type ChargeApi = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  openProcess(tenant: Tenant, options?: OpenProcessOptions): Promise<string>;
  dailyServiceOf(processId: string): string;
  addItem(tenant: Tenant, spec: ItemSpec): Promise<string>;
  addCatalogOnly(tenant: Tenant, spec: { freeAllowance?: number; quantityCap?: number }): Promise<string>;
  reajust(tenant: Tenant, serviceCatalogId: string, unitPrice: number): Promise<void>;
  post(tenant: Tenant, processId: string, body: Record<string, unknown>, as?: { role?: string; permissions?: readonly string[] }): Promise<{ status: number; body: any }>;
  list(tenant: Tenant, processId: string): Promise<any[]>;
  statement(tenant: Tenant, processId: string, query?: string): Promise<{ status: number; body: any }>;
  statementAs(tenant: Tenant, processId: string, query: string, permissions: readonly string[], role?: string): Promise<{ status: number; body: any }>;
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
      charges.setProfileForTests(tenant.id, profileId, {
        scope: "PUBLIC_AGREEMENT",
        model: options.dateRule === undefined ? "ROLLING_24H" : "DATE_BASED",
        cap: "SIX_MONTHS",
        dailyServiceCatalogId,
        dailyDateMidnightRule: options.dateRule === "midnight",
        dailyDateOvernightRule: options.dateRule === "overnight",
      });
      charges.setTimezoneForTests(tenant.id, process.id, "America/Sao_Paulo");
      return process.id;
    },
    dailyServiceOf(processId) {
      return dailyServices.get(processId) as string;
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
    async statementAs(tenant, processId, query, permissions, role) {
      return requestJson(this.baseUrl, `/api/v1/impound-processes/${processId}/charges/statement${query}`, { headers: headers(tenant, permissions, role) });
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
