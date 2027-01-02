import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-LEG-M12-12C (fatia 2) — atomicidade da criação do processo com itens de cobrança, PELA ROTA, no PostgreSQL e sob
// o papel efêmero NOSUPERUSER NOBYPASSRLS (a RLS FORCE é real). Toda resposta de erro deixa ZERO linhas em
// `impound_processes`, `process_charges` e `custody_events` da organização (perda de dado é GRAVE, §13 do plano).
//
// T-D4: o preço do 2º item muda entre a resolução do serviço e a gravação (barreira determinística dentro do
//       resolvedor — sem relógio) ⇒ a releitura FOR SHARE dentro da tx dá 422 `entry_charge_preview_stale` e nada fica.
//       Variante do plano: o 2º item chega com o eco de `unit_amount` divergente ⇒ 422 antes da tx, nada fica.
// T-D5: `entered_at` no futuro ⇒ 422 e nada fica.  T-D6: item DAILY ⇒ 422 e nada fica.
// T-D7: o índice e as CHECKs do encargo conferidos por NOME e TEXTO INTEIRO normalizado.
// T-D8: 2 REMOVAL no mesmo processo ⇒ 23505 nomeando `process_charges_removal_once_key`.
// M30 (Emenda 1, EM1): o tipo de veículo some entre a leitura e o INSERT ⇒ 422 `vehicle_type_not_found` e nada fica.
//
// O app do teste roda em `memory` só para o RBAC por cabeçalho de desenvolvimento; o serviço do processo é montado à
// mão sobre os repositórios Prisma do papel efêmero. Por isso TODO import de `src/` é dinâmico (depois do env).
// Dados sintéticos; preços fictícios.

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const connectionString = process.env.DATABASE_URL;
const CASE_TIMEOUT_MS = 120_000;

type Json = Record<string, any>;
type ServiceFactory = (options?: { readonly resolverHook?: (catalogId: string) => Promise<void>; readonly vehicleTypeHook?: () => Promise<void> }) => unknown;

type Org = {
  readonly tenantId: string;
  readonly userId: string;
  readonly profileId: string;
  readonly yardId: string;
  readonly removalCatalogId: string;
  readonly additionalCatalogId: string;
  readonly removalTariffId: string;
  readonly additionalTariffId: string;
  readonly dailyCatalogId: string;
  readonly dailyTariffId: string;
  readonly carTypeId: string;
};

function normalize(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

if (!connectionString) {
  test("B-LEG-M12-12C · atomicidade -db exige DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole;
  let server: Server;
  let base: string;
  let makeService: ServiceFactory;
  let current: unknown;
  const tenants: string[] = [];

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const express = (await import("express")).default;
    const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
    const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { RlsPrismaBranchRepository } = await import("../src/modules/branches/branch-prisma.repository.js");
    const { RlsPrismaVehicleTypeRepository } = await import("../src/modules/vehicle-types/vehicle-types-prisma.repository.js");
    const { RlsPrismaTariffRepository } = await import("../src/modules/tariffs/tariff-prisma.repository.js");
    const { RlsPrismaPriceTableRepository } = await import("../src/modules/price-tables/price-table-prisma.repository.js");
    const { resolveTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
    const { resolvePublishedPriceTableIdsScoped } = await import("../src/modules/price-tables/price-table-resolution.js");

    const tariffRepo = new RlsPrismaTariffRepository(role.client);
    const priceRepo = new RlsPrismaPriceTableRepository(role.client);
    const vehicleTypes = new RlsPrismaVehicleTypeRepository(role.client);
    makeService = (options = {}) =>
      new ImpoundService(
        new RlsPrismaImpoundRepository(role.client),
        undefined,
        undefined,
        undefined,
        undefined,
        new RlsPrismaBranchRepository(role.client),
        {
          async findById(tenantId: string, id: string) {
            const found = await vehicleTypes.findById(tenantId, id);
            await options.vehicleTypeHook?.();
            return found;
          },
        },
        async (input) => {
          await options.resolverHook?.(input.serviceCatalogId);
          return resolveTariff(tariffRepo, (i) => resolvePublishedPriceTableIdsScoped(priceRepo, i), input);
        },
        tariffRepo,
      );
    current = makeService();

    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createImpoundRouter(async () => current as never));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const tenantId of tenants) {
      await admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          // A trilha de custódia é append-only (gatilho): a limpeza do teste roda em modo réplica, só nesta tx.
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function seedOrg(): Promise<Org> {
    const suffix = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `Pátio Entrada ${suffix}`, slug: `patio-entrada-${suffix}` } });
    tenants.push(tenant.id);
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Operador do Pátio", email: `op-${suffix}@entrada.invalid`, status: "active" } });
    const daily = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: daily.id },
    });
    const removal = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Remoção", custody_profile_id: profile.id } });
    const additional = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Adicional de pátio" } });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio Central", address: "Rua Exemplo, 1" } });
    const table = await admin.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela ${suffix}`, currency: "BRL", status: "published", is_active: true } });
    const tariff = (serviceId: string, price: string, billing: string) =>
      admin.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id, service_catalog_id: serviceId, name: null, unit_price: price, currency: "BRL", origin: "test", status: "active", is_active: true, billing_mode: billing } });
    const removalTariff = await tariff(removal.id, "210.00", "AMOUNT");
    const additionalTariff = await tariff(additional.id, "35.50", "UNIT");
    const dailyTariff = await tariff(daily.id, "40.00", "DAILY");
    const car = await admin.vehicleType.create({ data: { tenant_id: tenant.id, name: `Automóvel ${suffix}`, category: "CAR" } });
    return {
      tenantId: tenant.id,
      userId: user.id,
      profileId: profile.id,
      yardId: yard.id,
      removalCatalogId: removal.id,
      additionalCatalogId: additional.id,
      removalTariffId: removalTariff.id,
      additionalTariffId: additionalTariff.id,
      dailyCatalogId: daily.id,
      dailyTariffId: dailyTariff.id,
      carTypeId: car.id,
    };
  }

  function entry(org: Org, overrides: Json = {}): Json {
    return {
      profile_id: org.profileId,
      yard_id: org.yardId,
      origin_authority: "Autoridade Municipal",
      owner_name: "Pessoa Teste",
      vehicle_plate: "ABC1D23",
      vehicle_brand: "Fabricante",
      vehicle_model: "Modelo",
      vehicle_color: "Cor",
      removal_document_number: "REM-0001",
      vehicle_type_id: org.carTypeId,
      ...overrides,
    };
  }

  const removalItem = (org: Org, overrides: Json = {}): Json => ({
    source: "PROFILE_REMOVAL",
    kind: "REMOVAL",
    tariff_id: org.removalTariffId,
    service_catalog_id: org.removalCatalogId,
    quantity: "1",
    unit_amount: "210.00",
    currency: "BRL",
    ...overrides,
  });
  const additionalItem = (org: Org, overrides: Json = {}): Json => ({
    kind: "ADDITIONAL",
    tariff_id: org.additionalTariffId,
    service_catalog_id: org.additionalCatalogId,
    quantity: "2",
    unit_amount: "35.50",
    currency: "BRL",
    ...overrides,
  });

  async function post(org: Org, body: Json): Promise<{ status: number; body: Json }> {
    const response = await fetch(`${base}/impound-processes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "manager" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Json };
  }

  /** Contagem lida pela conexão administrativa (sem RLS): nada pode ter ficado, nem escondido da organização. */
  async function counts(tenantId: string): Promise<{ processes: number; charges: number; events: number }> {
    const [row] = await admin.$queryRaw<Array<{ processes: bigint; charges: bigint; events: bigint }>>`
      SELECT (SELECT count(*) FROM impound_processes WHERE tenant_id = ${tenantId}::uuid) AS processes,
             (SELECT count(*) FROM process_charges WHERE tenant_id = ${tenantId}::uuid) AS charges,
             (SELECT count(*) FROM custody_events WHERE tenant_id = ${tenantId}::uuid) AS events`;
    return { processes: Number(row?.processes), charges: Number(row?.charges), events: Number(row?.events) };
  }

  test("controle: POST com REMOVAL + ADDITIONAL grava 1 processo, 2 encargos com o preço da tarifa e 3 eventos", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const response = await post(org, entry(org, { charge_items: [removalItem(org), additionalItem(org)] }));
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.deepEqual(await counts(org.tenantId), { processes: 1, charges: 2, events: 3 });
    const charges = await admin.$queryRaw<Array<{ kind: string; unit_amount: string; total_amount: string; tariff_id: string }>>`
      SELECT kind, unit_amount::text AS unit_amount, total_amount::text AS total_amount, tariff_id::text AS tariff_id
      FROM process_charges WHERE tenant_id = ${org.tenantId}::uuid ORDER BY kind`;
    assert.deepEqual(charges, [
      { kind: "ADDITIONAL", unit_amount: "35.50", total_amount: "71.00", tariff_id: org.additionalTariffId },
      { kind: "REMOVAL", unit_amount: "210.00", total_amount: "210.00", tariff_id: org.removalTariffId },
    ]);
    const types = await admin.$queryRaw<Array<{ type: string }>>`
      SELECT type FROM custody_events WHERE tenant_id = ${org.tenantId}::uuid ORDER BY seq`;
    assert.deepEqual(types.map((row) => row.type), ["STATUS_CHANGE", "CHARGE_ACCRUAL", "CHARGE_ACCRUAL"]);
  });

  test("tarifa geral explícita é aceita na entrada e conserva o preço no Postgres", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    await admin.tariff.update({ where: { id: org.additionalTariffId }, data: { service_catalog_id: null, applies_to_all_services: true, legacy_all_services: false } });
    const response = await post(org, entry(org, { charge_items: [removalItem(org), additionalItem(org)] }));
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.deepEqual(await counts(org.tenantId), { processes: 1, charges: 2, events: 3 });
    const rows = await admin.$queryRaw<Array<{ unit_amount: string; total_amount: string }>>`
      SELECT unit_amount::text, total_amount::text FROM process_charges
      WHERE tenant_id = ${org.tenantId}::uuid AND tariff_id = ${org.additionalTariffId}::uuid`;
    assert.deepEqual(rows, [{ unit_amount: "35.50", total_amount: "71.00" }]);
  });

  test("T-D4: o preço do 2º item muda entre a resolução e a gravação ⇒ 422 entry_charge_preview_stale e 0 linhas nas três tabelas", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    let changed = 0;
    // Barreira determinística: o resolvedor do 2º item altera a tarifa pela conexão administrativa ANTES de devolver.
    // O serviço já leu o preço antigo (eco confere); só a releitura FOR SHARE dentro da tx de criação vê o novo.
    current = makeService({
      resolverHook: async (catalogId) => {
        if (catalogId !== org.additionalCatalogId) return;
        changed += await admin.$executeRaw`UPDATE tariffs SET unit_price = 36.00 WHERE id = ${org.additionalTariffId}::uuid`;
      },
    });
    try {
      const response = await post(org, entry(org, { charge_items: [removalItem(org), additionalItem(org)] }));
      assert.equal(changed, 1, "a barreira rodou (a tarifa do 2º item mudou no meio)");
      assert.equal(response.status, 422, JSON.stringify(response.body));
      assert.equal(response.body.error?.reason, "entry_charge_preview_stale");
      assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
    } finally {
      current = makeService();
    }
  });

  test("T-D4 (variante do plano): o 2º item chega com eco de unit_amount divergente ⇒ 422 entry_charge_preview_stale e 0 linhas", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const response = await post(org, entry(org, { charge_items: [removalItem(org), additionalItem(org, { unit_amount: "30.00" })] }));
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error?.reason, "entry_charge_preview_stale");
    assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
  });

  for (const [quantity, reason, field] of [
    ["10000000000.00", "informed_quantity_out_of_range", "quantity"],
    ["9999999999.99", "total_amount_out_of_range", "totalAmount"],
  ] as const) {
    test(`T-P12-DB: abertura recusa ${reason} com campo e 0/0/0 pela rota`, { timeout: CASE_TIMEOUT_MS }, async () => {
      current = makeService();
      const org = await seedOrg();
      const response = await post(org, entry(org, { charge_items: [additionalItem(org, { quantity })] }));
      assert.equal(response.status, 422, JSON.stringify(response.body));
      assert.equal(response.body.error?.reason, reason);
      assert.equal(response.body.error?.field, field);
      assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
    });
  }

  test("T-D5: entered_at no futuro ⇒ 422 entry_date_in_future (field enteredAt) e 0 linhas nas três tabelas", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const future = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const response = await post(org, entry(org, { entered_at: future, charge_items: [removalItem(org)] }));
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error?.reason, "entry_date_in_future");
    assert.equal(response.body.error?.field, "enteredAt");
    assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
  });

  test("T-D6: item DAILY ⇒ 422 daily_is_engine_only e 0 linhas nas três tabelas", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const daily = { kind: "DAILY", tariff_id: org.dailyTariffId, service_catalog_id: org.dailyCatalogId, quantity: "1", unit_amount: "40.00", currency: "BRL" };
    const response = await post(org, entry(org, { charge_items: [removalItem(org), daily] }));
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error?.reason, "daily_is_engine_only");
    assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
  });

  test("T-D7: índice de remoção única e CHECKs do encargo conferidos por nome e texto inteiro normalizado", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [index] = await admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'process_charges_removal_once_key'`;
    assert.equal(
      normalize(index?.indexdef ?? ""),
      "CREATE UNIQUE INDEX process_charges_removal_once_key ON public.process_charges USING btree (tenant_id, process_id) WHERE (kind = 'REMOVAL'::text)",
    );
    const constraints = await admin.$queryRaw<Array<{ conname: string; def: string }>>`
      SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.process_charges'::regclass
        AND conname IN ('process_charges_unit_amount_chk', 'process_charges_quantity_chk', 'process_charges_total_amount_chk')
      ORDER BY conname`;
    assert.deepEqual(
      constraints.map((row) => [row.conname, normalize(row.def)]),
      [
        ["process_charges_quantity_chk", "CHECK ((quantity >= (0)::numeric))"],
        ["process_charges_total_amount_chk", "CHECK (((kind = 'ADJUSTMENT'::text) OR (total_amount >= (0)::numeric)))"],
        ["process_charges_unit_amount_chk", "CHECK ((unit_amount >= (0)::numeric))"],
      ],
    );
  });

  test("T-D8: 2 REMOVAL no mesmo processo ⇒ 23505 nomeando process_charges_removal_once_key", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const created = await post(org, entry(org, { charge_items: [removalItem(org)] }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const processId = created.body.data.id as string;
    const insert = () =>
      admin.$executeRaw`INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount)
                        VALUES (${org.tenantId}::uuid, ${processId}::uuid, 'REMOVAL', 1, 210.00, 210.00)`;
    await assert.rejects(insert(), (error: unknown) => {
      const text = String((error as { message?: string }).message ?? error);
      return text.includes("23505") && text.includes("process_charges_removal_once_key");
    });
    const [row] = await admin.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM process_charges WHERE tenant_id = ${org.tenantId}::uuid AND kind = 'REMOVAL'`;
    assert.equal(Number(row?.n), 1, "segue 1 remoção só");
  });

  test("M30 (Emenda 1): o tipo de veículo some entre a leitura e o INSERT ⇒ 422 vehicle_type_not_found e 0 linhas", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    let removed = 0;
    // Barreira determinística: o leitor do tipo devolve o registro e, antes de o serviço seguir, o apaga.
    current = makeService({
      vehicleTypeHook: async () => {
        removed += await admin.$executeRaw`DELETE FROM vehicle_types WHERE id = ${org.carTypeId}::uuid`;
      },
    });
    try {
      const response = await post(org, entry(org, { vehicle_type_id: org.carTypeId, charge_items: [removalItem(org)] }));
      assert.equal(removed, 1, "a barreira rodou (o tipo sumiu no meio)");
      assert.equal(response.status, 422, JSON.stringify(response.body));
      assert.equal(response.body.error?.reason, "vehicle_type_not_found");
      assert.equal(response.body.error?.field, "vehicleTypeId");
      assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
    } finally {
      current = makeService();
    }
  });

  test("P-1246: abertura incompleta não grava e reenvio da pré-entrada é idempotente", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const incomplete = await post(org, entry(org, { owner_name: null }));
    assert.equal(incomplete.status, 422, JSON.stringify(incomplete.body));
    assert.equal(incomplete.body.error?.reason, "creation_requirement_missing");
    assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
    const body = entry(org, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", vehicle_unidentified: false, client_action_id: randomUUID() });
    const first = await post(org, body);
    const second = await post(org, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.ok(second.status === 200 || second.status === 201, JSON.stringify(second.body));
    assert.equal(second.body.data.id, first.body.data.id);
    assert.deepEqual(await counts(org.tenantId), { processes: 1, charges: 0, events: 1 });
  });
  test("P-1246: corrigir com placa sem conteúdo recusa sem mudar a ficha ou a trilha", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const created = await post(org, entry(org, { entry_mode: "simple_preentry", vehicle_unidentified: false }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id as string;
    const url = `${base}/impound-processes/${id}`;
    const headers = { "content-type": "application/json", "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "manager" };
    const received = await fetch(`${url}/transitions`, { method: "POST", headers, body: JSON.stringify({ to: "RECEPTION" }) });
    const receipt = await received.json() as Json;
    assert.equal(received.status, 200, JSON.stringify(receipt));
    assert.equal(receipt.data.status, "RECEPTION");
    const before = await counts(org.tenantId);

    for (const field of ["vehicle_plate", "vehiclePlate"]) {
      const response = await fetch(url, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ [field]: "---", owner_name: "Alteração que não pode ser gravada" }),
      });
      const body = await response.json() as Json;
      assert.deepEqual([response.status, body.error?.reason, body.error?.field], [422, "creation_requirement_missing", "vehicle_plate"]);
    }
    const saved = await admin.impoundProcess.findUniqueOrThrow({
      where: { id },
      select: { vehicle_plate: true, owner_name: true },
    });
    assert.deepEqual(saved, { vehicle_plate: "ABC1D23", owner_name: "Pessoa Teste" });
    assert.deepEqual(await counts(org.tenantId), before);
  });

  test("T-B-DB01/04: pré-entrada da recepção usa o tenant do ator e não grava dinheiro", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const other = await seedOrg();
    const body = entry(org, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", vehicle_unidentified: false, tenant_id: other.tenantId });
    const response = await post(org, body);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.data.status, "IN_REMOVAL");
    assert.equal(response.body.data.enteredAt, null);
    assert.equal(response.body.data.serviceOrderId, null);
    assert.equal(response.body.data.preentrySource, "RECEPTION_WEB");
    assert.equal("tenant_id" in response.body.data, false);
    assert.equal("custodyHashHead" in response.body.data, false);
    assert.deepEqual(await counts(org.tenantId), { processes: 1, charges: 0, events: 1 });
    assert.deepEqual(await counts(other.tenantId), { processes: 0, charges: 0, events: 0 });
    const events = await admin.custodyEvent.findMany({ where: { tenant_id: org.tenantId } });
    assert.deepEqual(events[0]?.payload, { from: null, to: "IN_REMOVAL", reason: "simple_preentry_created", source: "RECEPTION_WEB" });
  });

  test("T-B-DB01: pátio ou perfil de outro tenant são 404 sem gravação", { timeout: CASE_TIMEOUT_MS }, async () => {
    current = makeService();
    const org = await seedOrg();
    const other = await seedOrg();
    for (const patch of [{ yard_id: other.yardId }, { profile_id: other.profileId }]) {
      const response = await post(org, entry(org, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", vehicle_unidentified: false, ...patch }));
      assert.equal(response.status, 404, JSON.stringify(response.body));
      assert.equal(response.body.error?.reason, "not_found");
      assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
      assert.deepEqual(await counts(other.tenantId), { processes: 0, charges: 0, events: 0 });
    }
  });

  test("T-B-DB04: falha no evento após INSERT reverte o processo pela rota", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { RlsPrismaBranchRepository } = await import("../src/modules/branches/branch-prisma.repository.js");
    const real = new RlsPrismaImpoundRepository(role.client);
    const failing = new Proxy(real, {
      get(target, property) {
        if (property === "createProcess") return (input: Parameters<typeof real.createProcess>[0]) =>
          real.createProcess({ ...input, openingEvent: { ...input.openingEvent, actorId: randomUUID() } });
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    current = new ImpoundService(failing, undefined, undefined, undefined, undefined, new RlsPrismaBranchRepository(role.client));
    try {
      const response = await post(org, entry(org, { entry_mode: "simple_preentry", owner_name: "Pessoa Teste", vehicle_unidentified: false }));
      assert.ok(response.status >= 400, JSON.stringify(response.body));
      assert.deepEqual(await counts(org.tenantId), { processes: 0, charges: 0, events: 0 });
      const anchors = await admin.auditLog.count({ where: { tenant_id: org.tenantId, action: "impound.custody_event.appended" } });
      assert.equal(anchors, 0);
    } finally { current = makeService(); }
  });
}
