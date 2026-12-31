import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.LOG_LEVEL = "silent";

const { PrismaFineRepository } = await import("../src/modules/fines/fine-prisma.repository.js");
const { InMemoryFineRepository } = await import("../src/modules/fines/fine.repository.js");
const { FineService } = await import("../src/modules/fines/fine.service.js");
const { runFineDueNotifications } = await import("../src/modules/fines/fine.notifications.js");
const { PrismaDamageRepository } = await import("../src/modules/damages/damage-prisma.repository.js");
const { InMemoryDamageRepository } = await import("../src/modules/damages/damage.repository.js");
const { DamageService } = await import("../src/modules/damages/damage.service.js");
const { PrismaMaintenanceOrderRepository } = await import("../src/modules/maintenance-orders/maintenance-order-prisma.repository.js");
const { InMemoryMaintenanceOrderRepository } = await import("../src/modules/maintenance-orders/maintenance-order.repository.js");
const { runMaintenanceDueNotifications } = await import("../src/modules/maintenance-orders/maintenance-order.notifications.js");

// B-VIATURA-PATIO-BASE — multas e avarias seguem o pátio de base da viatura, como a manutenção; o aviso de prazo só chega a
// quem vê a viatura. Com PostgreSQL e sessão real: tests/b-cad-vehicle-base-yard-db.test.ts.

const tenantId = randomUUID();
const userId = randomUUID();
const yardId = randomUUID();
const page = { tenantId, limit: 10, offset: 0 };
const notFound = (error: { statusCode?: number; reason?: string }) => error.statusCode === 404 && error.reason === "not_found";

function clientWith(scopes: ReadonlyArray<Record<string, unknown>>) {
  const wheres: any[] = [];
  const record = (result: unknown) => async ({ where }: { where: unknown }) => {
    wheres.push(where);
    return result;
  };
  const table = { findMany: record([]), count: record(0), findFirst: record(null), updateManyAndReturn: record([]) };
  const attachments: string[] = [];
  const touch = (name: string, result: unknown) => async () => {
    attachments.push(name);
    return result;
  };
  const client = {
    fine: table, damage: table, maintenanceOrder: table,
    damageAttachment: { findMany: touch("list", []), findFirst: touch("find", null), create: touch("create", {}), deleteMany: touch("delete", {}) },
    userAccessScope: { findMany: async () => scopes },
    user: { findFirst: async () => null, findMany: async ({ where }: { where: { tenant_id: string } }) => {
      assert.equal(where.tenant_id, tenantId, "a busca de condutor fica na organização");
      return [];
    } },
    userRoleAssignment: { count: async () => 0 },
  };
  return { client: client as never, wheres, attachments };
}

const scope = (extra: Record<string, unknown>) => ({
  id: randomUUID(), tenant_id: tenantId, user_id: userId, branch_id: null, yard_id: null, yard_group_id: null, ...extra,
});
const ofYard = () => clientWith([scope({ scope_type: "YARD", yard_id: yardId })]);
const reach = { OR: [
  { vehicle: { is: { base_yard_id: null } } },
  { vehicle: { is: { base_yard_id: { in: [yardId] } } } },
  { created_by: userId },
] };

// A lista de multas lê itens, contagem e totais do servidor; a de avarias, itens e contagem. Todas no mesmo recorte.
for (const [name, Repository, listReads] of [["multa", PrismaFineRepository, 3], ["avaria", PrismaDamageRepository, 2]] as const) {
  test(`${name}: lista, total e detalhe saem recortados pelo pátio de base da viatura`, async () => {
    const { client, wheres } = ofYard();
    const repository = new Repository(client);
    await repository.list({ ...page, search: "freio", visibleTo: userId });
    await repository.findById(tenantId, randomUUID(), userId);
    assert.equal(wheres.length, listReads + 1);
    for (const where of wheres) {
      assert.equal(where.AND[0].tenant_id, tenantId);
      assert.deepEqual(where.AND[1], reach);
    }
  });

  test(`${name}: empresa inteira e contas internas leem sem recorte; sem alcance, só as sem base`, async () => {
    const wide = clientWith([scope({ scope_type: "ORGANIZATION" })]);
    await new Repository(wide.client).list({ ...page, visibleTo: userId });
    assert.deepEqual(wide.wheres, Array.from({ length: listReads }, () => ({ tenant_id: tenantId })));

    const internal = clientWith([]);
    await new Repository(internal.client).list(page);
    assert.deepEqual(internal.wheres[0], { tenant_id: tenantId });

    const none = clientWith([]);
    await new Repository(none.client).list({ ...page, visibleTo: "sessao-sem-cadastro" });
    assert.deepEqual(none.wheres[0].AND[1], { OR: [
      { vehicle: { is: { base_yard_id: null } } },
      { vehicle: { is: { base_yard_id: { in: [] } } } },
    ] });
  });
}

test("a busca da multa por texto e prazo não perde o filtro próprio dela", async () => {
  const { client, wheres } = ofYard();
  await new PrismaFineRepository(client).list({ ...page, search: "freio", prazoFrom: new Date(), visibleTo: userId });
  assert.equal(wheres[0].AND[0].OR.length, 8);
  assert.equal(wheres[0].AND[0].AND.length, 1);
});

test("avaria: gravar e mexer nos anexos relê o alcance na mesma transação e não toca no que está fora", async () => {
  const { client, wheres, attachments } = ofYard();
  const repository = new PrismaDamageRepository(client);
  const damageId = randomUUID();
  assert.equal(await repository.update({ tenantId, damageId, descricao: "Outra" }, userId), undefined);
  assert.deepEqual(wheres[0].AND, [{ tenant_id: tenantId, id: damageId }, reach]);
  assert.equal(await repository.createAttachment({ tenantId, damageId, fileUrl: "x" }, userId), undefined);
  assert.deepEqual(await repository.listAttachments(tenantId, damageId, userId), []);
  assert.equal(await repository.findAttachmentById(tenantId, damageId, randomUUID(), userId), undefined);
  assert.equal(await repository.deleteAttachment(tenantId, damageId, randomUUID(), userId), undefined);
  assert.deepEqual(attachments, []);
  for (const where of wheres) assert.deepEqual(where.AND[1], reach);
});

test("o serviço de multas diz quem está lendo na lista, no detalhe, na edição e na conta a pagar; fora do alcance é 404", async () => {
  const readers: Array<string | undefined> = [];
  class Spy extends InMemoryFineRepository {
    override list(input: Parameters<InMemoryFineRepository["list"]>[0]) {
      readers.push(input.visibleTo);
      return super.list(input);
    }
    override async findById(tenant: string, id: string, visibleTo?: string) {
      readers.push(visibleTo);
      return visibleTo === undefined ? super.findById(tenant, id) : undefined;
    }
  }
  const repository = new Spy();
  const service = new FineService(repository);
  const actor = { tenantId, userId, roles: [], permissions: [] };
  const fine = await repository.create({
    tenantId, vehicleId: randomUUID(), numeroAuto: "A-1", dataInfracao: new Date(), orgao: "Órgão", valor: 10, status: "recebida",
  });
  await service.list(actor, {});
  await assert.rejects(service.get(actor, fine.id), notFound);
  await assert.rejects(service.update(actor, fine.id, { orgao: "Outro" }), notFound);
  await assert.rejects(service.assertPayableDispositionAllowed(actor, fine.id), notFound);
  assert.deepEqual(readers, [userId, userId, userId, userId]);
});

test("o serviço de avarias diz quem está lendo em todas as ações; fora do alcance é 404", async () => {
  const readers: Array<string | undefined> = [];
  class Spy extends InMemoryDamageRepository {
    override list(input: Parameters<InMemoryDamageRepository["list"]>[0]) {
      readers.push(input.visibleTo);
      return super.list(input);
    }
    override async findById(tenant: string, id: string, visibleTo?: string) {
      readers.push(visibleTo);
      return visibleTo === undefined ? super.findById(tenant, id) : undefined;
    }
  }
  const service = new DamageService(new Spy());
  const actor = { tenantId, userId, roles: [], permissions: [] };
  const id = randomUUID();
  await service.list(actor, {});
  const actions = [
    () => service.get(actor, id),
    () => service.getWithAttachments(actor, id),
    () => service.update(actor, id, { descricao: "Outra" }),
    () => service.decideDiscount(actor, id, { client_action_id: randomUUID(), decision: "waive", reason: "Motivo registrado" }),
    () => service.listAttachments(actor, id),
    () => service.getAttachmentDownload(actor, id, randomUUID()),
    () => service.deleteAttachment(actor, id, randomUUID()),
  ];
  for (const action of actions) await assert.rejects(action, notFound);
  assert.deepEqual(readers, Array(actions.length + 1).fill(userId));
});

test("multas e preventivas a vencer: a consulta por pessoa sai recortada e o aviso só vai a quem vê a viatura", async () => {
  const now = new Date();
  const until = new Date(now.getTime() + 1);
  const { client, wheres } = ofYard();
  await new PrismaFineRepository(client).listDue(tenantId, now, until, userId);
  await new PrismaMaintenanceOrderRepository(client).listDuePreventive(tenantId, now, until, userId);
  await new PrismaFineRepository(client).listDue(tenantId, now, until);
  assert.deepEqual(wheres[0].AND[1], reach);
  assert.deepEqual(wheres[1].AND[1], reach);
  assert.equal(wheres[2].tenant_id, tenantId);

  const outsider = randomUUID();
  const soon = new Date(now.getTime() + 60_000);
  class Fines extends InMemoryFineRepository {
    override async listDue(tenant: string, from: Date, to: Date, visibleTo?: string) {
      return visibleTo === outsider ? [] : super.listDue(tenant, from, to);
    }
  }
  class Orders extends InMemoryMaintenanceOrderRepository {
    override async listDuePreventive(tenant: string, from: Date, to: Date, visibleTo?: string) {
      return visibleTo === outsider ? [] : super.listDuePreventive(tenant, from, to);
    }
  }
  const fines = new Fines();
  const orders = new Orders();
  await fines.create({
    tenantId, vehicleId: randomUUID(), numeroAuto: "A-2", dataInfracao: now, orgao: "Órgão", valor: 10, status: "recebida", prazoPagamento: soon,
  });
  await orders.create({ tenantId, vehicleId: randomUUID(), type: "preventiva", status: "agendada", description: "Revisão", scheduledFor: soon });
  const told: string[] = [];
  const context = {
    tenantId, now, recipientUserIds: [outsider, userId],
    notificationService: { createNotification: async (input: { type: string; recipientUserId: string }) => {
      told.push(`${input.type}:${input.recipientUserId}`);
      return input;
    } } as never,
  };
  await runFineDueNotifications({ ...context, repository: fines });
  await runMaintenanceDueNotifications({ ...context, repository: orders });
  assert.deepEqual(told, [`fine.due:${userId}`, `maintenance.due:${userId}`]);
});
