import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PrismaFinancialInstitutionRepository } from "../src/modules/financial-institutions/financial-institution-prisma.repository.js";
import type { FinancialInstitutionRepository } from "../src/modules/financial-institutions/financial-institution.repository.js";
import { FinancialInstitutionService } from "../src/modules/financial-institutions/financial-institution.service.js";
import type { FinancialInstitution, FinancialInstitutionActorContext } from "../src/modules/financial-institutions/financial-institution.types.js";

const TENANT = randomUUID();
const actor = { tenantId: TENANT, userId: randomUUID(), roles: [], permissions: [] } as unknown as FinancialInstitutionActorContext;

function institution(overrides: Partial<FinancialInstitution>): FinancialInstitution {
  return { id: randomUUID(), name: "Financeira Exemplo", isActive: true, aliases: [], createdAt: new Date(), updatedAt: new Date(), ...overrides };
}

test("B-LEG-M12-07b: financeira comum a todas (sem organização) não se altera pela organização", async () => {
  const global = institution({ tenantId: undefined });
  let updates = 0;
  const repository: FinancialInstitutionRepository = {
    create: async () => { throw new Error("não usado"); },
    list: async () => { throw new Error("não usado"); },
    findById: async () => global,
    update: async () => { updates += 1; return global; },
  };
  const service = new FinancialInstitutionService(repository);
  await assert.rejects(service.update(actor, global.id, { is_active: false }), (error: unknown) => {
    const failure = error as { statusCode?: number; reason?: string };
    return failure.statusCode === 403 && failure.reason === "global_catalog_read_only";
  });
  assert.equal(updates, 0);

  const own = institution({ tenantId: TENANT });
  repository.findById = async () => own;
  await service.update(actor, own.id, { is_active: false });
  assert.equal(updates, 1);
});

test("B-LEG-M12-07b: a lista conta os veículos em pátio por financeira e traz o nome de quem cadastrou, só da organização", async () => {
  const creator = randomUUID();
  const withVehicles = { id: randomUUID(), tenant_id: TENANT, name: "Banco Exemplo", is_active: true, aliases: null, created_by: creator, updated_by: null, created_at: new Date(), updated_at: new Date() };
  const globalRow = { ...withVehicles, id: randomUUID(), tenant_id: null, name: "Crédito Exemplo", created_by: null };
  const calls: { users?: { where: Record<string, unknown> }; groupBy?: { where: { tenant_id: string; status: { in: string[] } } } } = {};
  const client = {
    financialInstitution: { findMany: async () => [withVehicles, globalRow], count: async () => 2 },
    user: { findMany: async (args: { where: Record<string, unknown> }) => { calls.users = args; return [{ id: creator, name: "Pessoa Exemplo" }]; } },
    impoundProcess: {
      groupBy: async (args: { where: { tenant_id: string; status: { in: string[] } } }) => {
        calls.groupBy = args;
        return [{ financial_institution_id: withVehicles.id, _count: { _all: 3 } }];
      },
    },
  };
  const repository = new PrismaFinancialInstitutionRepository(client as never);
  const result = await repository.list({ tenantId: TENANT, limit: 50, offset: 0 });

  assert.deepEqual(result.items.map((item) => [item.name, item.processCount, item.createdByName, item.tenantId === undefined]), [
    ["Banco Exemplo", 3, "Pessoa Exemplo", false],
    ["Crédito Exemplo", 0, undefined, true],
  ]);
  assert.equal(calls.users?.where.tenant_id, TENANT);
  assert.equal(calls.groupBy?.where.tenant_id, TENANT);
  const statuses = calls.groupBy?.where.status.in ?? [];
  for (const inYard of ["RECEPTION", "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "JUDICIAL_HOLD"]) assert.ok(statuses.includes(inYard), inYard);
  for (const gone of ["IN_REMOVAL", "RELEASED", "CLOSED"]) assert.ok(!statuses.includes(gone), gone);
});
