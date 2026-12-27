import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { Prisma } from "@prisma/client";
import type { Request } from "express";

import { PrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { registerLegacyCheckInTx } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { LegacyBilledPeriodCheckService } from "../src/modules/release/legacy-billed-period-check.service.js";
import { parseLegacyCheckBody } from "../src/modules/release/legacy-billed-period-check.validators.js";
import { LegacyBilledPeriodCheckController } from "../src/modules/release/release.controller.js";

const tenantId = randomUUID();
const processId = randomUUID();
const userId = randomUUID();
const serviceId = randomUUID();
const now = new Date("2026-06-20T18:00:00Z");
const actor: ChargeActorContext = {
  tenantId, userId, roles: ["manager"], permissions: ["charging:create", "charging:settle", "release:process"],
};
const manual = { kind: "ADDITIONAL", description: "Lavagem", amount: "19.35" };
const shown = [{ id: serviceId, name: "Higienização" }];
const confirmed = { ...manual, distinct_from_catalog: true, confirmed_catalog_services: shown };
const catalog = { service_catalog_id: serviceId, quantity: "1", seen_unit_price_cents: 5000 };
const standing: ProcessCharge = {
  id: randomUUID(), tenantId, processId, kind: "ADDITIONAL", description: "Serviço", serviceCatalogId: serviceId,
  quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", currency: "BRL", createdAt: now, updatedAt: now,
};
const body = (new_items: unknown[]) => ({
  status: "confirmed", nothing_billed: true, expected_check_id: null, other_charges: { answer: "posted", new_items },
});

// Só as fronteiras de persistência são simuladas. O registro, a validação e a resposta são os do produto.
function setup(t: TestContext, lines: ProcessCharge[]) {
  const posted: ProcessCharge[] = [];
  const audits: unknown[] = [];
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ id: userId, status: "ACTIVE_CUSTODY", entered_at: now, yard_id: null, profile_id: randomUUID() }],
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION", branch_id: null }] },
    legacyRecordMap: { count: async () => 1 },
    historicalLink: { count: async () => 0 },
    impoundRelease: { count: async () => 0 },
    legacyBilledPeriodCheck: {
      findFirst: async () => null, findMany: async () => [],
      create: async ({ data }: { data: unknown }) => data,
    },
    serviceCatalog: { findMany: async ({ where }: { where: { tenant_id: string; id: { in: string[] } } }) => {
      assert.equal(where.tenant_id, tenantId);
      return where.id.in.map((id) => ({ id, name: id === serviceId ? "Higienização" : "Polimento" }));
    } },
    auditLog: { create: async ({ data }: { data: { metadata: unknown } }) => audits.push(data.metadata) },
  } as unknown as Prisma.TransactionClient;
  const charges = PrismaChargeRepository.prototype;
  t.mock.method(charges, "loadAccrualContext", async () => ({ timezone: "America/Sao_Paulo" }));
  t.mock.method(charges, "listCharges", async () => lines);
  t.mock.method(charges, "createManualCharge", async (input: Partial<ProcessCharge>) => {
    const line = { ...standing, serviceCatalogId: undefined, ...input, id: randomUUID() };
    posted.push(line);
    return line;
  });
  const service = new LegacyBilledPeriodCheckService({
    repository: {
      register: (input) => registerLegacyCheckInTx(tx, input),
      review: async () => { throw new Error("Revisão inesperada"); },
      queue: async () => { throw new Error("Fila inesperada"); },
    },
    getProcess: async () => undefined,
    accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    accrueProcess: async () => ({ examined: true, accrued: 0, errors: 0 }),
    resolveTariff: async () => undefined,
    clock: () => now,
  });
  const controller = new LegacyBilledPeriodCheckController(async () => service);
  const register = (items: unknown[]) => controller.register({
    tenantContext: actor, params: { processId }, body: body(items),
  } as unknown as Request);
  return { register, posted, audits };
}

test("nome igual normalizado recusa mesmo com confirmação", async (t) => {
  const { register, posted } = setup(t, [standing]);
  for (const item of [manual, confirmed]) {
    await assert.rejects(register([{ ...item, description: " HIGIENIZACAO " }]), {
      statusCode: 422, reason: "legacy_mixed_charge_repeated",
    });
  }
  assert.equal(posted.length, 0);
});

test("nome diferente pede confirmação e devolve os nomes originais sem gravar", async (t) => {
  const otherServiceId = randomUUID();
  const { register, posted, audits } = setup(t, [standing, { ...standing, id: randomUUID(), serviceCatalogId: otherServiceId }]);
  for (const item of [manual, { ...manual, distinct_from_catalog: false }]) {
    const result = await register([item]);
    assert.equal(result.status, 422);
    assert.deepEqual(result.body.error, {
      code: "RELEASE_LEGACY_CHECK_INVALID", reason: "legacy_mixed_charge_needs_confirmation",
      message: "Confirme se a cobrança digitada é de outro serviço.",
      description: "Lavagem", catalog_names: ["Higienização", "Polimento"],
      catalog_services: [...shown, { id: otherServiceId, name: "Polimento" }],
      typed_items: [manual],
    });
  }
  assert.deepEqual([posted.length, audits.length], [0, 0]);
});

test("catálogo do mesmo pedido exige confirmação mesmo quando vem depois", async (t) => {
  const { register, posted } = setup(t, []);
  const result = await register([manual, catalog]);
  assert.equal(result.status, 422);
  assert.ok(result.body.error && "catalog_names" in result.body.error);
  assert.deepEqual(result.body.error.catalog_names, ["Higienização"]);
  assert.equal(posted.length, 0);
});

test("confirmação grava uma vez e audita a lista confirmada", async (t) => {
  const { register, posted, audits } = setup(t, [standing]);
  assert.equal((await register([confirmed])).status, 201);
  assert.deepEqual(posted.map((line) => line.totalAmount), ["19.35"]);
  assert.equal(audits.length, 1);
  assert.deepEqual((audits[0] as Record<string, unknown>).mixedChargeConfirmations,
    [{ chargeId: posted[0]!.id, code: "distinct_from_catalog", catalogServices: shown }]);
  assert.doesNotMatch(JSON.stringify(audits), /Lavagem|19\.35/);
});

test("pedido antigo sem catálogo passa sem confirmação", async (t) => {
  const { register, posted, audits } = setup(t, []);
  assert.equal((await register([manual])).status, 201);
  assert.equal(posted.length, 1);
  assert.doesNotMatch(JSON.stringify(audits), /distinct_from_catalog/);
});

test("catálogo totalmente estornado não conta", async (t) => {
  const reversal: ProcessCharge = {
    ...standing, id: randomUUID(), kind: "ADJUSTMENT", adjustmentOfChargeId: standing.id, totalAmount: "-50.00",
  };
  const { register, posted } = setup(t, [standing, reversal]);
  assert.equal((await register([manual])).status, 201);
  assert.equal(posted.length, 1);
});

test("confirmação de um item não libera o outro", async (t) => {
  const { register, posted, audits } = setup(t, [standing]);
  const result = await register([confirmed, { ...manual, description: "Limpeza" }]);
  assert.equal(result.status, 422);
  assert.ok(result.body.error && "description" in result.body.error);
  assert.equal(result.body.error.description, "Limpeza");
  assert.deepEqual([posted.length, audits.length], [0, 0]);
});

test("só o item digitado aceita confirmação booleana", () => {
  for (const value of ["true", 1, null]) {
    assert.throws(() => parseLegacyCheckBody(body([{ ...manual, distinct_from_catalog: value }])), { reason: "invalid_flag" });
  }
  assert.throws(() => parseLegacyCheckBody(body([{ ...catalog, distinct_from_catalog: true }])), { reason: "unexpected_field" });
});
