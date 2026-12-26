// B-LEG-M03-03b — T-41 do plano v3 (§9) e A-33 da 03b: a auditoria do §6, pela ROTA real (o roteador de produção
// `createChargeRouter`, o controlador e o `EnterpriseAuditLogService` de verdade).
//   - `charging.charge.created` sai em todo lançamento, com a metadata da allowlist `{kind, hasCatalogItem}`;
//   - `charging.statement.projected` sai na simulação (com `asOf`), com `{asOfDate}`; sem `asOf`, nada;
//   - um TEXTO-sentinela (na descrição) e um VALOR-sentinela (no unitário e na quantidade) não aparecem em
//     auditoria, nem no log do app, nem no evento de custódia.
// Como em memória `recordRequestAuditBestEffort` só grava no modo prisma, o teste liga o modo e entrega ao
// singleton do Prisma um ESCRITOR FALSO que só captura o `auditLog.create` (nenhum banco). O serviço de
// encargos é o de memória, injetado no roteador. A gravação no Postgres de verdade é medida em
// `tests/charging-item-terms-db.test.ts`. O log é lido de um processo filho que sobe o app real com LOG_LEVEL=debug.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEXT_SENTINEL = "SENTINELA-TEXTO-M0303B-7f3a";
const VALUE_SENTINEL = "4321.98";
const PERMISSIONS = "charging:create,charging:entry_items,charging:read,charging:project,screen:impound_charges";
// A allowlist do §6 para a 03b, por ação.
const ALLOWED_METADATA: Record<string, readonly string[]> = {
  "charging.charge.created": ["kind", "hasCatalogItem"],
  "charging.statement.projected": ["asOfDate"],
};

type Captured = { tenant_id: string; action: string; entity: string; entity_id: string | null; metadata: Record<string, unknown> };
const captured: Captured[] = [];
let server: Server | undefined;
let baseUrl = "";
let tenantId = "";
let processId = "";
let serviceCatalogId = "";
let impoundEvents: () => Promise<readonly unknown[]>;

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.DATABASE_URL ??= "postgresql://auditoria-falsa:x@127.0.0.1:9/nenhum"; // o pool nunca conecta: o escritor é falso
  const fakeTx = {
    $executeRaw: async () => 1,
    auditLog: {
      create: async ({ data }: { data: Captured }) => {
        captured.push(data);
        return { id: randomUUID(), ...data, created_at: new Date() };
      },
    },
  };
  (globalThis as { prisma?: unknown }).prisma = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(fakeTx) };

  const [{ default: express }, { env }, { createChargeRouter }, charge, impound, catalog, tariffs, prices] = await Promise.all([
    import("express"),
    import("../src/config/env.js"),
    import("../src/modules/charging/charge.routes.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
  ]);
  // B-LEG-M03-03r — portão de pátio da cobrança lê a MESMA semente de impound em memória que este arnês já usa,
  // em vez do `createDefaultImpoundService()` env-gated (que no job `backend` chega a um armazém vazio/porta errada).
  const [{ setChargeScopeHooksForTests }, { ImpoundError }] = await Promise.all([
    import("../src/modules/charging/charge.process-access.js"),
    import("../src/modules/impound/impound.types.js"),
  ]);
  setChargeScopeHooksForTests({
    processReader: async (actor, processId) => {
      const process = await impound.getMemoryImpoundRepositoryForTests().findProcessById(actor.tenantId, processId);
      if (!process) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
      return process;
    },
  });
  const service = charge.createMemoryChargeService();
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter(async () => service));
  // O modo prisma só liga a GRAVAÇÃO da auditoria (o serviço de encargos já foi resolvido em memória acima).
  (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";

  tenantId = randomUUID();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const repo = impound.getMemoryImpoundRepositoryForTests();
  const opened = await repo.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
  });
  processId = opened.id;
  await repo.applyTransition({
    tenantId,
    processId,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name: "Km rodado", requiresDestination: false, status: "active", freeAllowance: 10 });
  serviceCatalogId = item.id;
  const daily = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name: "Diária", requiresDestination: false, status: "active" });
  const table = await prices.getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  const tariffRepo = tariffs.getMemoryTariffRepositoryForTests();
  await tariffRepo.create({ tenantId, priceTableId: table.id, serviceCatalogId, name: "Km", unitPrice: 2.5, currency: "BRL", origin: "test", billingMode: "DISTANCE", status: "active" });
  await tariffRepo.create({ tenantId, priceTableId: table.id, serviceCatalogId: daily.id, name: "Diária", unitPrice: 30, currency: "BRL", origin: "test", billingMode: "DAILY", status: "active" });
  charge.getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: daily.id });
  impoundEvents = () => repo.listEvents(tenantId, processId);

  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server!.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  // B-LEG-M03-03r — o gancho é estado de módulo e não é limpo por resetChargeRuntimeForTests: reset obrigatório.
  (await import("../src/modules/charging/charge.process-access.js")).setChargeScopeHooksForTests({});
});

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(baseUrl + route, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": PERMISSIONS },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function callTo(targetProcessId: string, body: unknown): Promise<{ status: number; body: any }> {
  return call("POST", `/api/v1/impound-processes/${targetProcessId}/entry-charges`, body);
}

function tomorrowInSaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 86_400_000));
}

test("T-41/A-33: lançamento com item e manual registram charging.charge.created só com {kind, hasCatalogItem}", async () => {
  captured.length = 0;
  const withItem = await call("POST", `/api/v1/impound-processes/${processId}/charges`, {
    kind: "ADDITIONAL",
    serviceCatalogId,
    informedQuantity: VALUE_SENTINEL,
    description: TEXT_SENTINEL,
  });
  assert.equal(withItem.status, 201, JSON.stringify(withItem.body));
  const manual = await call("POST", `/api/v1/impound-processes/${processId}/charges`, {
    kind: "ADDITIONAL",
    quantity: "1",
    unit_amount: VALUE_SENTINEL,
    description: TEXT_SENTINEL,
  });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  const rows = captured.filter((row) => row.action === "charging.charge.created");
  assert.equal(rows.length, 2, "uma linha de auditoria por lançamento");
  assert.deepEqual(rows.map((row) => [row.entity, row.entity_id, row.tenant_id]), [
    ["process_charge", withItem.body.data.id, tenantId],
    ["process_charge", manual.body.data.id, tenantId],
  ]);
  assert.deepEqual(rows.map((row) => pick(row.metadata, ALLOWED_METADATA["charging.charge.created"]!)), [
    { kind: "ADDITIONAL", hasCatalogItem: true },
    { kind: "ADDITIONAL", hasCatalogItem: false },
  ]);
});

test("charging-m03-03-audit — entrada e isenção", async () => {
  captured.length = 0;
  const impound = await import("../src/modules/impound/impound.service.js");
  const open = async () => (await impound.getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria", completedAt: new Date(),
  })).id;
  const itemProcess = await open();
  const exemptionProcess = await open();
  const entry = await callTo(itemProcess, {
    clientActionId: randomUUID(), items: [{ serviceCatalogId, informedQuantity: "12.00" }],
  });
  assert.equal(entry.status, 201, JSON.stringify(entry.body));
  const exemptionReason = "SENTINELA-MOTIVO-ISENCAO-M0303C";
  const exemption = await callTo(exemptionProcess, { clientActionId: randomUUID(), exemptionReason });
  assert.equal(exemption.status, 201, JSON.stringify(exemption.body));
  const rows = captured.filter((row) => row.action.startsWith("charging.entry_"));
  assert.deepEqual(rows.map((row) => [row.action, pick(row.metadata, row.action === "charging.entry_composition.registered"
    ? ["itemCount", "kinds", "idempotentReplay"] : ["hasExemption"])]), [
    ["charging.entry_composition.registered", { itemCount: 1, kinds: ["ADDITIONAL"], idempotentReplay: false }],
    ["charging.entry_exemption.registered", { hasExemption: true }],
  ]);
  // Allowlist EXATA por ação (o `pick` acima só confere os valores): fora o envelope comum do serviço de
  // auditoria, nenhuma chave além das da ação — motivo, valor, tenant e payload nunca entram.
  const envelope = new Set(["actorType", "actorEmail", "outcome", "severity", "correlationId", "requestId", "ipAddress", "userAgent", "resourceType", "resourceId"]);
  const allowed: Record<string, readonly string[]> = {
    "charging.entry_composition.registered": ["itemCount", "kinds", "idempotentReplay"],
    "charging.entry_exemption.registered": ["hasExemption"],
  };
  for (const row of rows) {
    const extra = Object.keys(row.metadata ?? {}).filter((key) => !envelope.has(key) && !allowed[row.action]!.includes(key));
    assert.deepEqual(extra, [], `${row.action}: ${JSON.stringify(row.metadata)}`);
  }
  const encoded = JSON.stringify(rows);
  assert.equal(encoded.includes(exemptionReason), false);
  assert.equal(encoded.includes("12.00"), false);
});

test("T-41/A-33: a simulação registra charging.statement.projected só com {asOfDate}; sem asOf, nenhuma linha", async () => {
  captured.length = 0;
  const plain = await call("GET", `/api/v1/impound-processes/${processId}/charges/statement`);
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  assert.equal(captured.length, 0, "a leitura sem asOf não audita (comportamento de hoje)");
  const asOfDate = tomorrowInSaoPaulo();
  const simulated = await call("GET", `/api/v1/impound-processes/${processId}/charges/statement?asOf=${asOfDate}`);
  assert.equal(simulated.status, 200, JSON.stringify(simulated.body));
  assert.equal(captured.length, 1);
  assert.deepEqual([captured[0]!.action, captured[0]!.entity, captured[0]!.entity_id], ["charging.statement.projected", "process_charge_statement", processId]);
  assert.deepEqual(pick(captured[0]!.metadata, ALLOWED_METADATA["charging.statement.projected"]!), { asOfDate });
});

test("T-41/A-33: nenhuma chave de metadata fora da allowlist do §6 nem fora do envelope do serviço de auditoria", async () => {
  captured.length = 0;
  await call("POST", `/api/v1/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", serviceCatalogId, informedQuantity: "12.00" });
  await call("GET", `/api/v1/impound-processes/${processId}/charges/statement?asOf=${tomorrowInSaoPaulo()}`);
  assert.equal(captured.length, 2);
  // O envelope que o EnterpriseAuditLogService põe em TODA linha (correlação, resultado, severidade) é comum a todos os
  // módulos; o que a ação acrescenta tem de estar na allowlist dela.
  // (buildAuditMetadata em src/modules/core-saas/audit/audit-log.service.ts).
  const envelope = new Set(["actorType", "actorEmail", "outcome", "severity", "correlationId", "requestId", "ipAddress", "userAgent", "resourceType", "resourceId"]);
  for (const row of captured) {
    const extra = Object.keys(row.metadata ?? {}).filter((key) => !envelope.has(key) && !ALLOWED_METADATA[row.action]!.includes(key));
    assert.deepEqual(extra, [], `${row.action}: ${JSON.stringify(row.metadata)}`);
  }
});

test("T-41/A-33: o texto-sentinela e o valor-sentinela não estão na auditoria nem no evento de custódia", async () => {
  const audit = JSON.stringify(captured);
  const events = JSON.stringify(await impoundEvents());
  assert.ok(events.includes("CHARGE_ACCRUAL"), "controle: a cadeia de custódia recebeu os lançamentos");
  for (const sentinel of [TEXT_SENTINEL]) {
    assert.equal(audit.includes(sentinel), false, "auditoria");
    assert.equal(events.includes(sentinel), false, "evento de custódia");
  }
  // O valor-sentinela é quantidade/unitário: a auditoria não carrega valor algum; o evento de custódia carrega os
  // campos de dinheiro de sempre (PR-07), mas NENHUM campo novo da 03b (proveniência).
  assert.equal(audit.includes(VALUE_SENTINEL), false, "auditoria sem valor");
  for (const key of ["serviceCatalogId", "billingMode", "informedQuantity", "franchiseApplied", "capApplied", "description"]) {
    assert.equal(events.includes(`"${key}"`), false, `evento de custódia sem ${key}`);
  }
});

test("T-41: o log do app real (LOG_LEVEL=debug) não carrega o texto nem o valor sentinela", () => {
  const url = (relative: string) => pathToFileURL(path.join(ROOT, relative)).href;
  const script = `
    process.env.LOG_LEVEL = "debug";
    process.env.CORE_SAAS_PERSISTENCE = "memory";
    const { randomUUID } = await import("node:crypto");
    const { createApp } = await import(${JSON.stringify(url("src/app.ts"))});
    const { CoreSaasRegistry } = await import(${JSON.stringify(url("src/modules/core-saas/services/core-saas.service.ts"))});
    const { MemoryCoreSaasAdapter } = await import(${JSON.stringify(url("src/modules/core-saas/services/memory-core-saas.adapter.ts"))});
    const { InMemoryCoreSaasStore } = await import(${JSON.stringify(url("src/modules/core-saas/store/core-saas.store.ts"))});
    const impound = await import(${JSON.stringify(url("src/modules/impound/impound.service.ts"))});
    const charge = await import(${JSON.stringify(url("src/modules/charging/charge.service.ts"))});
    const catalog = await import(${JSON.stringify(url("src/modules/service-catalog/service-catalog.service.ts"))});
    const tariffs = await import(${JSON.stringify(url("src/modules/tariffs/tariff.service.ts"))});
    const prices = await import(${JSON.stringify(url("src/modules/price-tables/price-table.service.ts"))});
    const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
    const tenant = core.createTenant({ name: "Organização log", modules: ["dashboard"] });
    const repo = impound.getMemoryImpoundRepositoryForTests();
    const t0 = new Date(Date.now() - 3600000);
    const profileId = randomUUID();
    const opened = await repo.openFromRemovalAtomic({ tenantId: tenant.id, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: t0 });
    await repo.applyTransition({ tenantId: tenant.id, processId: opened.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0 } });
    const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId: tenant.id, name: "Km", requiresDestination: false, status: "active" });
    const table = await prices.getMemoryPriceTableRepositoryForTests().create({ tenantId: tenant.id, name: "Tabela", currency: "BRL", version: 1, status: "published" });
    await tariffs.getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: table.id, serviceCatalogId: item.id, name: "Km", unitPrice: 2.5, currency: "BRL", origin: "test", billingMode: "DISTANCE", status: "active" });
    charge.getMemoryChargeRepositoryForTests().setProfileForTests(tenant.id, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
    const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port + "/api/v1/impound-processes/" + opened.id;
    const headers = { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": ${JSON.stringify(PERMISSIONS)} };
    const statuses = [];
    for (const body of [
      { kind: "ADDITIONAL", serviceCatalogId: item.id, informedQuantity: ${JSON.stringify(VALUE_SENTINEL)}, description: ${JSON.stringify(TEXT_SENTINEL)} },
      { kind: "ADDITIONAL", serviceCatalogId: item.id, informedQuantity: "1.00", unitAmount: ${JSON.stringify(VALUE_SENTINEL)}, description: ${JSON.stringify(TEXT_SENTINEL)} },
      { kind: "ADDITIONAL", quantity: "1", unit_amount: ${JSON.stringify(VALUE_SENTINEL)}, description: ${JSON.stringify(TEXT_SENTINEL)} },
    ]) {
      const response = await fetch(base + "/charges", { method: "POST", headers, body: JSON.stringify(body) });
      statuses.push(response.status);
      await response.text();
    }
    const simulated = await fetch(base + "/charges/statement?asOf=2999-01-01", { headers });
    statuses.push(simulated.status);
    await simulated.text();
    await new Promise((resolve) => server.close(resolve));
    console.log("FILHO-STATUS " + statuses.join(","));
  `;
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: ROOT,
    env: { ...process.env, LOG_LEVEL: "debug", CORE_SAAS_PERSISTENCE: "memory", NODE_ENV: "test" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.match(output, /FILHO-STATUS 201,422,201,200/, "controle: os quatro pedidos rodaram (o do meio é o 422 de unitAmount)");
  assert.match(output, /\/charges/, "controle: o log do app registrou as requisições");
  assert.equal(output.includes(TEXT_SENTINEL), false, "texto-sentinela no log");
  assert.equal(output.includes(VALUE_SENTINEL), false, "valor-sentinela no log");
});

function pick(metadata: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => key in (metadata ?? {})).map((key) => [key, metadata[key]]));
}
