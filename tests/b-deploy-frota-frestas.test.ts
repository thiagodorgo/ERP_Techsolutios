import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { FLEET_NOTICE_SCREENS, hiddenFleetSources } from "../src/modules/notifications/fleet-notice-access.js";

// B-DEPLOY-ACESSOS-INICIAIS · F7 — a parte que não precisa de banco: o mapa origem do aviso → tela da Frota e o recorte
// no repositório em memória. A prova com login e PostgreSQL está em tests/b-deploy-frota-frestas-db.test.ts.

test("F7 mapa: sem tela nenhuma, toda origem da Frota fica escondida; cada tela abre só a sua", () => {
  assert.deepEqual([...hiddenFleetSources([])].sort(), ["fine", "insurance_policy", "maintenance_item", "maintenance_order"]);
  assert.deepEqual([...hiddenFleetSources(["screen:fleet.fines"])].sort(), ["insurance_policy", "maintenance_item", "maintenance_order"]);
  assert.deepEqual([...hiddenFleetSources(["screen:fleet.maintenance"])].sort(), ["fine", "insurance_policy"]);
  assert.deepEqual(hiddenFleetSources(["screen:fleet.fines", "screen:fleet.insurance", "screen:fleet.maintenance"]), []);
  // A permissão de ler multa, que vem do papel, não substitui a liberação da tela.
  assert.ok(hiddenFleetSources(["fines:read", "notifications:read"]).includes("fine"));
});

test("F7 mapa: toda origem de aviso que os módulos da Frota gravam está no mapa", () => {
  const writers = [
    "src/modules/fines/fine.notifications.ts",
    "src/modules/insurance-policies/insurance-policy.notifications.ts",
    "src/modules/insurance-policies/insurance-policy.service.ts",
    "src/modules/maintenance-orders/maintenance-order.notifications.ts",
    "src/modules/maintenance-orders/maintenance-order.service.ts",
  ];
  for (const file of writers) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const written = [...source.matchAll(/\bsource_?[tT]ype: "([a-z_]+)"/g)].map((match) => match[1]!);
    assert.ok(written.length > 0, `${file}: nenhuma origem encontrada; a leitura deste teste envelheceu`);
    for (const sourceType of written) assert.ok(Object.hasOwn(FLEET_NOTICE_SCREENS, sourceType), `${file}: ${sourceType} fora do mapa`);
  }
});

test("F7 memória: lista, contagem, ler, ler todos e arquivar ignoram o aviso escondido", async () => {
  const { InMemoryNotificationRepository } = await import("../src/modules/notifications/notification.repository.js");
  const { NotificationService } = await import("../src/modules/notifications/notification.service.js");
  const repository = new InMemoryNotificationRepository();
  const service = new NotificationService(repository);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const actorWith = (...permissions: Permission[]) => ({ tenantId, userId, roles: ["manager" as const], permissions });
  const notice = (sourceType: string | undefined) =>
    service.createNotification({ tenantId, recipientUserId: userId, type: "t", title: "Aviso", message: "m", sourceType });
  const plain = await notice(undefined);
  const fine = await notice("fine");

  const closed = actorWith("notifications:read");
  assert.deepEqual((await service.listMyNotifications(closed)).map((item) => item.id), [plain.id]);
  assert.equal(await service.countUnread(closed), 1);
  const notFound = { statusCode: 404, code: "NOTIFICATION_NOT_FOUND" };
  await assert.rejects(service.markAsRead(closed, fine.id), notFound);
  await assert.rejects(service.archiveNotification(closed, fine.id), notFound);
  assert.equal(await service.markAllAsRead(closed), 1);

  const open = actorWith("screen:fleet.fines");
  assert.equal(await service.countUnread(open), 1, "a multa continua por ler");
  assert.equal((await service.listMyNotifications(open)).length, 2);
});

test("F7 disparo: quem não tem tela da Frota ainda recebe o ponto de reposição, que é do Estoque", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ runFleetAlerts }, inventory, notifications] = await Promise.all([
    import("../src/modules/notifications/fleet-alerts.runner.js"),
    import("../src/modules/inventory/inventory.service.js"),
    import("../src/modules/notifications/notification.service.js"),
  ]);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const repository = inventory.getMemoryInventoryRepositoryForTests() as any;
  const item = await repository.createItem({ tenantId, sku: "F7-REP", name: "Peça", unit: "un", minQuantity: 0, leadTimeDays: 10, safetyStock: 5, createdBy: userId, updatedBy: userId });
  await repository.createMovement({ tenantId, itemId: item.id, type: "entrada", quantidadeSinalizada: 100, unitCost: 1 });
  await repository.createMovement({ tenantId, itemId: item.id, type: "saida", quantidadeSinalizada: -90 });

  const summary = await runFleetAlerts({ tenantId, recipients: [{ userId, permissions: ["notifications:read"] }] });
  assert.deepEqual(summary, { maintenance: 0, fines: 0, insurance: 0, reorder: 1 });

  const inbox = await notifications.createMemoryNotificationService().listMyNotifications({ tenantId, userId, roles: ["manager"], permissions: ["notifications:read"] });
  assert.deepEqual(inbox.map((notice) => notice.type), ["inventory.reorder_point"]);
});

test("D01-F7 destinatários aplicam o padrão da Frota por fonte de papel antes das concessões individuais", async () => {
  const { PrismaNotificationRepository } = await import("../src/modules/notifications/notification-prisma.repository.js");
  const tenantId = randomUUID();
  const source = (key: string, keys: string[] = ["notifications:read"]) => ({ role: { key, role_permissions: keys.map(key => ({ permission: { key } })) } });
  const grant = (effect: string, key: string) => ({ effect, permission: { key } });
  const rows = [
    { id: "gestor", status: "active", role_assignments: [source("manager")], permission_grants: [] },
    { id: "financeiro", status: "active", role_assignments: [source("finance")], permission_grants: [] },
    { id: "escritorio", status: "active", role_assignments: [source("operator", ["notifications:read", "screen:fleet.maintenance", "maintenance_orders:read"])], permission_grants: [] },
    { id: "negado", status: "active", role_assignments: [source("finance")], permission_grants: [grant("allow", "screen:fleet.fines"), grant("deny", "screen:fleet.fines")] },
    { id: "nominal", status: "active", role_assignments: [source("manager")], permission_grants: [grant("allow", "screen:fleet.fines")] },
    { id: "uniao", status: "active", role_assignments: [source("manager"), source("finance")], permission_grants: [] },
  ];
  const repository = new PrismaNotificationRepository({ user: { findMany: async (query: any) => {
    assert.deepEqual(query.where, { tenant_id: tenantId, status: "active" });
    assert.equal(query.include.permission_grants.where.revoked_at, null);
    assert.equal(query.include.permission_grants.where.OR[0].expires_at, null);
    return rows;
  } } } as never);
  const candidates = await repository.listRecipientCandidates(tenantId);
  const screens = ["screen:fleet.fines", "screen:fleet.insurance", "screen:fleet.maintenance"];
  assert.deepEqual(candidates.map(person => [person.userId, screens.filter(key => person.permissions.includes(key as Permission))]), [
    ["gestor", ["screen:fleet.maintenance"]],
    ["financeiro", screens],
    ["escritorio", []],
    ["negado", ["screen:fleet.insurance", "screen:fleet.maintenance"]],
    ["nominal", ["screen:fleet.fines", "screen:fleet.maintenance"]],
    ["uniao", screens],
  ]);
});
