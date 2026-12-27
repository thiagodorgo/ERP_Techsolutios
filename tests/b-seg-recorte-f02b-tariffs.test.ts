import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryPriceTableRepository } from "../src/modules/price-tables/price-table.repository.js";
import { buildTariffMutationOverlapChecker } from "../src/modules/price-tables/price-table-resolution.js";
import { InMemoryTariffRepository, type TariffRepository } from "../src/modules/tariffs/tariff.repository.js";
import { TariffService } from "../src/modules/tariffs/tariff.service.js";
import { TariffError } from "../src/modules/tariffs/tariff.types.js";

const tenantId = randomUUID();
const otherTenant = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const yardA = randomUUID();
const missing = randomUUID();
const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
const byYard = [{ scope_type: "YARD", yard_id: yardA }];
const byBranch = [{ scope_type: "BRANCH", branch_id: branchX }];
const byOrg = [{ scope_type: "ORGANIZATION" }];
const body = { billing_mode: "UNIT", valid_from: "2026-01-01", applies_to_all_services: true, unit_price: 10, origin: "manual" };
const listInput = { tenantId, limit: 100, offset: 0 };

function errorFields(error: unknown) {
  assert.ok(error instanceof TariffError);
  return [error.statusCode, error.code, error.reason, error.message];
}

const notFound = [404, "TARIFF_NOT_FOUND", "not_found", "Tariff was not found."];
const invalidTable = [400, "TARIFF_INVALID", "invalid_price_table_reference", "The referenced price table does not exist for this tenant."];
const forbidden = (error: unknown) => error instanceof TariffError && error.statusCode === 403 && error.reason === "branch_scope_forbidden";

async function fixture() {
  const tables = new InMemoryPriceTableRepository();
  const tariffs = new InMemoryTariffRepository(async (tenant, id) => {
    const table = await tables.findById(tenant, id);
    return table && (table.branchId ?? null);
  });
  const service = (grants: readonly PersistedUserAccessScope[], repository: TariffRepository = tariffs) => new TariffService(
    repository,
    buildTariffMutationOverlapChecker(tables, tariffs),
    {
      priceTables: tables,
      accessScopes: { listByUserForTenant: async () => grants },
      yardBranches: { listYardBranches: async (ids) => ids.includes(yardA) ? [{ yardId: yardA, branchId: branchX }] : [] },
    },
  );
  const table = (name: string, tenant: string, branchId?: string, status: "draft" | "published" = "draft") =>
    tables.create({ tenantId: tenant, name, branchId, currency: "BRL", version: 1, status });
  const add = async (name: string, tenant: string, branchId?: string, isActive = true) => {
    const parent = await table(name, tenant, branchId);
    return tariffs.create({
      tenantId: tenant, priceTableId: parent.id, name, isActive, unitPrice: 10, currency: "BRL", origin: "manual",
      billingMode: "UNIT", validFrom: new Date("2026-01-01"), appliesToAllServices: true, status: "active",
    });
  };
  const x = await add("Serviço X", tenantId, branchX);
  const y = await add("Serviço Y", tenantId, branchY);
  const general = await add("Serviço Geral", tenantId, undefined, false);
  const foreign = await add("Serviço de outra organização", otherTenant);
  return { tariffs, tables, table, service, x, y, general, foreign };
}

test("T-F02b/list: pátio vê sua filial e as gerais, com total recortado", async () => {
  const { service, x, general } = await fixture();
  const page = await service(byYard).list(actor, {});
  assert.deepEqual(page.items.map((row) => row.id).sort(), [x.id, general.id].sort());
  assert.equal(page.total, 2);
});

test("T-F02b/filter-search: a busca respeita o recorte", async () => {
  const { service, x } = await fixture();
  assert.deepEqual((await service(byYard).list(actor, { search: "serviço x" })).items.map((row) => row.id), [x.id]);
  assert.equal((await service(byYard).list(actor, { search: "serviço y" })).total, 0);
});

test("T-F02b/filter-price_table_id: tabela fora da lista se comporta como referência ausente", async () => {
  const { service, y, x, foreign } = await fixture();
  const list = (id: string) => service(byYard).list(actor, { price_table_id: id });
  assert.equal((await list(x.priceTableId)).total, 1);
  const absent = await list(missing);
  assert.equal(absent.total, 0);
  assert.deepEqual(await list(y.priceTableId), absent);
  assert.deepEqual(await list(foreign.priceTableId), absent);
});

test("T-F02b/filter-is_active: ativas e inativas respeitam o recorte", async () => {
  const { service, x, general } = await fixture();
  assert.deepEqual((await service(byYard).list(actor, { is_active: true })).items.map((row) => row.id), [x.id]);
  assert.deepEqual((await service(byYard).list(actor, { is_active: false })).items.map((row) => row.id), [general.id]);
});

test("T-F02b/filter-limit-offset: paginação e total usam a mesma população", async () => {
  const { service, x, general } = await fixture();
  const svc = service(byYard);
  const first = await svc.list(actor, { limit: 1, offset: 0 });
  const second = await svc.list(actor, { limit: 1, offset: 1 });
  const end = await svc.list(actor, { limit: 1, offset: 2 });
  assert.deepEqual([...first.items, ...second.items].map((row) => row.id).sort(), [x.id, general.id].sort());
  assert.deepEqual([first.total, second.total, end.total, end.items.length], [2, 2, 2, 0]);
});

test("T-F02b/get: tarifa visível abre e as demais usam o mesmo 404", async () => {
  const { service, x, y, general, foreign } = await fixture();
  const svc = service(byYard);
  assert.equal((await svc.get(actor, x.id)).id, x.id);
  assert.equal((await svc.get(actor, general.id)).id, general.id);
  for (const id of [y.id, foreign.id, missing]) {
    await assert.rejects(svc.get(actor, id), (error) => (assert.deepEqual(errorFields(error), notFound), true));
  }
});

test("T-F02b/update: tarifa visível sem edição recebe 403 e a autorizada grava", async () => {
  const { service, tariffs, x, y, general, foreign } = await fixture();
  const patch = { unit_price: 21 };
  await assert.rejects(service(byYard).update(actor, x.id, patch), forbidden);
  for (const id of [y.id, foreign.id, missing]) {
    await assert.rejects(service(byYard).update(actor, id, patch), (error) => (assert.deepEqual(errorFields(error), notFound), true));
  }
  assert.equal((await tariffs.findById(tenantId, x.id))?.unitPrice, 10);
  assert.equal((await service(byBranch).update(actor, x.id, patch)).unitPrice, 21);
  assert.equal((await service(byOrg).update(actor, general.id, patch)).unitPrice, 21);
});

test("T-F02b/create: filial cria na própria tabela e organização cria em todas", async () => {
  const { service, x, y, general, foreign, tariffs } = await fixture();
  const create = (grants: readonly PersistedUserAccessScope[], id: string) => service(grants).create(actor, { ...body, price_table_id: id });
  await assert.rejects(create(byYard, x.priceTableId), forbidden);
  for (const id of [y.priceTableId, foreign.priceTableId, missing]) {
    await assert.rejects(create(byBranch, id), (error) => (assert.deepEqual(errorFields(error), invalidTable), true));
  }
  assert.equal((await tariffs.list(listInput)).total, 3);
  assert.equal((await create(byBranch, x.priceTableId)).priceTableId, x.priceTableId);
  for (const tariff of [x, y, general]) {
    assert.equal((await create(byOrg, tariff.priceTableId)).priceTableId, tariff.priceTableId);
  }
});

test("T-F02b/no-grant: sem concessão a lista fica vazia e o detalhe fica ausente", async () => {
  const { service, x } = await fixture();
  const svc = service([]);
  assert.equal((await svc.list(actor, {})).total, 0);
  await assert.rejects(svc.get(actor, x.id), (error) => (assert.deepEqual(errorFields(error), notFound), true));
});

test("T-F02b/global-403: pátio vê a tarifa geral e precisa de organização inteira para gravá-la", async () => {
  const { service, general } = await fixture();
  const svc = service([...byYard, ...byBranch]);
  await assert.rejects(svc.update(actor, general.id, { unit_price: 21 }), forbidden);
  await assert.rejects(svc.create(actor, { ...body, price_table_id: general.priceTableId }), forbidden);
});

test("T-F02b/overlap-oculto: só quem pode gravar recebe o conflito real de sobreposição", async () => {
  const { service, tables, tariffs, table, y } = await fixture();
  const peer = await table("Par publicado", tenantId, branchY, "published");
  await tables.update({ tenantId, priceTableId: y.priceTableId, status: "published" }, branchY);
  await tariffs.create({ ...y, priceTableId: peer.id });
  const payload = { ...body, price_table_id: y.priceTableId };
  await assert.rejects(service(byOrg).create(actor, payload), (error: unknown) =>
    error instanceof TariffError && error.statusCode === 409 && error.reason === "tariff_overlap");
  await assert.rejects(service(byYard).create(actor, payload), (error) => (assert.deepEqual(errorFields(error), invalidTable), true));
});

test("T-F02b-NO-READER: as quatro portas recusam antes da primeira consulta", async () => {
  const calls: string[] = [];
  const repository = new InMemoryTariffRepository();
  const watched = new Proxy(repository, {
    get(target, name, receiver) {
      const member = Reflect.get(target, name, receiver);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        calls.push(String(name));
        return Reflect.apply(member, target, args);
      };
    },
  });
  const svc = new TariffService(watched);
  const unavailable = (error: unknown) => error instanceof TariffError && error.statusCode === 503 && error.reason === "scope_reader_unavailable";
  await assert.rejects(svc.list(actor, {}), unavailable);
  await assert.rejects(svc.get(actor, missing), unavailable);
  await assert.rejects(svc.create(actor, { ...body, price_table_id: missing }), unavailable);
  await assert.rejects(svc.update(actor, missing, {}), unavailable);
  assert.deepEqual(calls, []);
});

test("T-F02b-NO-WRITER: repositório persistente sem escrita com alcance recusa antes de consultar", async () => {
  const { tariffs, service, x } = await fixture();
  const repository = {
    create: tariffs.create.bind(tariffs), update: tariffs.update.bind(tariffs),
    list: tariffs.list.bind(tariffs), findById: tariffs.findById.bind(tariffs),
    findApplicable: tariffs.findApplicable.bind(tariffs),
  };
  const svc = service(byOrg, repository);
  const unavailable = (error: unknown) => error instanceof TariffError && error.statusCode === 503 && error.reason === "scope_reader_unavailable";
  await assert.rejects(svc.create(actor, { ...body, price_table_id: x.priceTableId }), unavailable);
  await assert.rejects(svc.update(actor, x.id, { unit_price: 21 }), unavailable);
  assert.equal((await tariffs.findById(tenantId, x.id))?.unitPrice, 10);
});
