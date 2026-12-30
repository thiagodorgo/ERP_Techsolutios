import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.LOG_LEVEL = "silent";

const { PrismaMaintenanceOrderRepository } = await import("../src/modules/maintenance-orders/maintenance-order-prisma.repository.js");
const { InMemoryMaintenanceOrderRepository } = await import("../src/modules/maintenance-orders/maintenance-order.repository.js");
const { MaintenanceOrderService } = await import("../src/modules/maintenance-orders/maintenance-order.service.js");

// B-VIATURA-PATIO-BASE — a manutenção segue o pátio de base da viatura, como a lista de viaturas e os abastecimentos: cada
// pátio vê as das suas e as das que ainda não têm base; quem vê a empresa inteira vê todas. Com PostgreSQL e sessão real:
// tests/b-cad-vehicle-base-yard-db.test.ts.

const tenantId = randomUUID();
const userId = randomUUID();
const yardId = randomUUID();

function clientWith(scopes: ReadonlyArray<Record<string, unknown>>) {
  const wheres: any[] = [];
  const record = (result: unknown) => async ({ where }: { where: unknown }) => {
    wheres.push(where);
    return result;
  };
  const client = {
    maintenanceOrder: { findMany: record([]), count: record(0), findFirst: record(null) },
    userAccessScope: { findMany: async () => scopes },
    user: { findFirst: async () => null },
    userRoleAssignment: { count: async () => 0 },
  };
  return { repository: new PrismaMaintenanceOrderRepository(client as never), wheres };
}

const scope = (extra: Record<string, unknown>) => ({
  id: randomUUID(), tenant_id: tenantId, user_id: userId, branch_id: null, yard_id: null, yard_group_id: null, ...extra,
});
const page = { tenantId, limit: 10, offset: 0 };

test("lista, total e detalhe da manutenção saem recortados pelo pátio de base da viatura", async () => {
  const { repository, wheres } = clientWith([scope({ scope_type: "YARD", yard_id: yardId })]);
  await repository.list({ ...page, search: "freio", visibleTo: userId });
  await repository.findById(tenantId, randomUUID(), userId);
  assert.equal(wheres.length, 3);
  for (const where of wheres) {
    assert.equal(where.AND[0].tenant_id, tenantId);
    assert.deepEqual(where.AND[1], { OR: [
      { vehicle: { is: { base_yard_id: null } } },
      { vehicle: { is: { base_yard_id: { in: [yardId] } } } },
      { created_by: userId },
    ] });
  }
  // A busca traz o próprio OR: ele não pode ser trocado pelo do pátio.
  assert.equal(wheres[0].AND[0].OR.length, 2);
});

test("quem vê a empresa inteira e as contas internas leem sem recorte; quem não tem alcance vê só as sem base e as suas", async () => {
  const wide = clientWith([scope({ scope_type: "ORGANIZATION" })]);
  await wide.repository.list({ ...page, visibleTo: userId });
  assert.deepEqual(wide.wheres, [{ tenant_id: tenantId }, { tenant_id: tenantId }]);

  const internal = clientWith([]);
  await internal.repository.list(page);
  assert.deepEqual(internal.wheres[0], { tenant_id: tenantId });

  const none = clientWith([]);
  await none.repository.list({ ...page, visibleTo: "sessao-sem-cadastro" });
  assert.deepEqual(none.wheres[0].AND[1], { OR: [
    { vehicle: { is: { base_yard_id: null } } },
    { vehicle: { is: { base_yard_id: { in: [] } } } },
  ] });
});

test("o serviço diz quem está lendo na lista, no detalhe, nos itens e na edição; fora do alcance é 404", async () => {
  const readers: Array<string | undefined> = [];
  class Spy extends InMemoryMaintenanceOrderRepository {
    override list(input: Parameters<InMemoryMaintenanceOrderRepository["list"]>[0]) {
      readers.push(input.visibleTo);
      return super.list(input);
    }
    override async findById(tenant: string, id: string, visibleTo?: string) {
      readers.push(visibleTo);
      return visibleTo === undefined ? super.findById(tenant, id) : undefined;
    }
  }
  const repository = new Spy();
  const service = new MaintenanceOrderService(repository);
  const actor = { tenantId, userId, roles: [], permissions: [] };
  const order = await repository.create({
    tenantId, vehicleId: randomUUID(), type: "corretiva", status: "agendada", description: "Troca de pastilha", createdBy: randomUUID(),
  });

  await service.list(actor, {});
  const notFound = (error: { statusCode?: number; reason?: string }) => error.statusCode === 404 && error.reason === "not_found";
  await assert.rejects(service.get(actor, order.id), notFound);
  await assert.rejects(service.listItems(actor, order.id), notFound);
  await assert.rejects(service.update(actor, order.id, { description: "Outra" }), notFound);
  assert.deepEqual(readers, [userId, userId, userId, userId]);
});
