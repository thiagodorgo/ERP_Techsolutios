import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";
import { InMemoryNotificationRepository } from "../src/modules/impound/impound.notifications.repository.js";
import { createMemoryNotificationService, NotificationService } from "../src/modules/impound/impound.notifications.service.js";
import type { NotificationActorContext } from "../src/modules/impound/impound.notifications.types.js";

// B-SEG-RECORTE-PATIO F07a — ordem do portão, recorte do repositório em memória, 503 sem leitor e composição.

const DAY = 86_400_000;
const tenantId = randomUUID();
const actor: NotificationActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:notify"] };
const yardA = randomUUID();
const yardB = randomUUID();
const profileA = randomUUID();
const profileB = randomUUID();
const processA = randomUUID();
const processB = randomUUID();
const reader = (...rows: Record<string, unknown>[]) => ({ listByUserForTenant: async () => rows }) as unknown as UserAccessScopeReader;
const onlyYardA = reader({ scope_type: "YARD", yard_id: yardA });
const organization = reader({ scope_type: "ORGANIZATION" });

async function memory(scopeReader: UserAccessScopeReader) {
  const process = (id: string, yardId: string, profileId: string, plate: string) => ({ id, tenantId, yardId, profileId, vehiclePlate: plate, status: "ACTIVE_CUSTODY", enteredAt: new Date(Date.now() - 12 * DAY) });
  const processes = [process(processA, yardA, profileA, "RF7A1"), process(processB, yardB, profileB, "RF7B1")];
  const repository = new InMemoryNotificationRepository({
    findProcessById: async (tenant: string, id: string) => (tenant === tenantId ? processes.find((item) => item.id === id) : undefined),
    listProcesses: async () => ({ items: processes, total: processes.length }),
    appendEvent: async () => ({}),
  } as never);
  const due = async (processId: string, kind: "OWNER_INITIAL" | "COMPLEMENTARY_EDICT") =>
    (await repository.markDue({ tenantId, processId, kind, dueAt: new Date(Date.now() - 2 * DAY), occurredAt: new Date() })).notification!;
  const ownerA = await due(processA, "OWNER_INITIAL");
  const ownerB = await due(processB, "OWNER_INITIAL");
  for (const [processId, channel] of [[processA, "POSTAL"], [processB, "EDICT"]] as const) {
    const edict = await due(processId, "COMPLEMENTARY_EDICT");
    await repository.issue({ tenantId, processId, notificationId: edict.id, channel, issuedAt: new Date(), occurredAt: new Date() });
  }
  return { repository, service: new NotificationService(repository, undefined, scopeReader), ownerA, ownerB };
}

const notFound = (error: unknown) => {
  const { statusCode, code, reason } = error as { statusCode?: number; code?: string; reason?: string };
  assert.deepEqual({ statusCode, code, reason }, { statusCode: 404, code: "NOTIFICATION_PROCESS_NOT_FOUND", reason: "process_not_found" });
  return true;
};
const unavailable = (error: unknown) => {
  const { statusCode, reason } = error as { statusCode?: number; reason?: string };
  assert.deepEqual({ statusCode, reason }, { statusCode: 503, reason: "scope_reader_unavailable" });
  return true;
};

test("T-F07a-SVC/gate: o processo fora do alcance é recusado antes de ler a trilha e antes de gravar", async () => {
  const calls: string[] = [];
  const spy = (name: string, value?: unknown) => async () => { calls.push(name); return value; };
  const service = new NotificationService({
    loadProcessLocation: spy("loadProcessLocation", { yardId: yardB, authorityId: profileB }),
    listNotifications: spy("listNotifications", []),
    waive: spy("waive", {}),
  } as never, { summaries: spy("summaries", new Map()) } as never, onlyYardA);
  await assert.rejects(service.list(actor, processB), notFound);
  await assert.rejects(service.waive(actor, processB, randomUUID(), { reason: "Motivo" }), notFound);
  assert.deepEqual(calls, ["loadProcessLocation", "loadProcessLocation"]);
});

test("T-F07a-SVC/list e waive: pátio, autoridade e organização alcançam; sem concessão e inexistente recebem o mesmo 404", async () => {
  const { repository, service, ownerA, ownerB } = await memory(onlyYardA);
  assert.equal((await service.list(actor, processA)).length, 2);
  await assert.rejects(service.list(actor, processB), notFound);
  await assert.rejects(service.list(actor, randomUUID()), notFound);
  await assert.rejects(service.waive(actor, processB, ownerB.id, { reason: "Motivo" }), notFound);
  assert.equal((await repository.findNotificationById(tenantId, ownerB.id))?.status, "DUE");
  assert.equal((await service.waive(actor, processA, ownerA.id, { reason: "Motivo" })).status, "WAIVED");
  const authority = new NotificationService(repository, undefined, reader({ scope_type: "AUTHORITY", jurisdiction_profile_id: profileB }));
  assert.equal((await authority.list(actor, processB)).length, 2);
  await assert.rejects(authority.list(actor, processA), notFound);
  await assert.rejects(new NotificationService(repository, undefined, reader()).list(actor, processA), notFound);
  const whole = new NotificationService(repository, undefined, organization);
  assert.equal((await whole.list(actor, processB)).length, 2);
  await assert.rejects(whole.list(actor, randomUUID()), notFound);
});

test("T-F07a-SVC/queue e trail: o repositório em memória recorta itens, totais, contagens e canal como o do banco", async () => {
  const { repository, service } = await memory(onlyYardA);
  const queue = await service.listToNotify(actor, {});
  assert.deepEqual([...new Set(queue.items.map((item) => item.vehicle.processId))], [processA]);
  assert.deepEqual([queue.total, queue.counts.all, queue.preferredChannel], [1, 1, "POSTAL"]);
  const trail = await service.listTrail(actor, {});
  assert.deepEqual([...new Set(trail.items.map((item) => item.vehicle.processId))], [processA]);
  assert.equal(trail.total, 2);
  assert.deepEqual(trail.counts, { DUE: 1, ISSUED: 1, WAIVED: 0, FAILED: 0 });

  const none = new NotificationService(repository, undefined, reader());
  const emptyQueue = await none.listToNotify(actor, {});
  assert.deepEqual([emptyQueue.items.length, emptyQueue.total, emptyQueue.counts.all, emptyQueue.preferredChannel], [0, 0, 0, undefined]);
  const emptyTrail = await none.listTrail(actor, {});
  assert.deepEqual([emptyTrail.items.length, emptyTrail.total, emptyTrail.counts.DUE, emptyTrail.counts.ISSUED], [0, 0, 0, 0]);

  const whole = new NotificationService(repository, undefined, organization);
  assert.deepEqual([(await whole.listToNotify(actor, {})).total, (await whole.listTrail(actor, {})).total], [2, 4]);
});

test("T-F07a-NO-READER: sem leitor, toda porta com ator responde 503 antes de qualquer consulta ou escrita", async () => {
  const calls: string[] = [];
  const recorder = new Proxy({}, { get: (_target, name) => async () => { calls.push(String(name)); return undefined; } }) as never;
  const dispatches = new NotificationDispatchService(recorder, recorder, recorder, recorder, recorder);
  const service = new NotificationService(recorder, dispatches);
  const id = randomUUID();
  for (const call of [
    () => service.list(actor, processA),
    () => service.listToNotify(actor, {}),
    () => service.listTrail(actor, {}),
    () => service.waive(actor, processA, id, { reason: "Motivo" }),
    () => service.issue(actor, processA, id, { channel: "POSTAL" }),
    () => service.registerPerformed(actor, processA, { channel: "POSTAL", issued_at: new Date(Date.now() - DAY).toISOString(), ar_number: "AR1" }),
    () => dispatches.list(actor, processA, id),
    () => dispatches.create(actor, processA, id, { channel: "POSTAL" }),
    () => dispatches.recordReturn(actor, processA, id, id, { result: "DELIVERED" }),
    () => dispatches.void(actor, processA, id, id, { reason: "Motivo" }),
    () => dispatches.letter(actor, processA, id, {}, true),
  ]) await assert.rejects(call(), unavailable);
  assert.deepEqual(calls, []);
});

test("T-F07a-REG: a varredura e o resumo do proprietário não têm ator e seguem sem leitor", async () => {
  const { repository } = await memory(organization);
  const service = new NotificationService(repository);
  assert.deepEqual(await service.markDueTenantScan(tenantId), { processed: 0, marked: 0, errors: 0 });
  assert.deepEqual(await service.markDueProcess(tenantId, processA, new Date()), { examined: true, marked: 0, errors: 0 });
  assert.equal(await service.markRepairPresentationOverdue(tenantId, processA, new Date(Date.now() - DAY), new Date()), true);
  const dispatches = new NotificationDispatchService({ listByNotifications: async () => [], list: async () => [] } as never, repository, {} as never);
  assert.equal((await dispatches.getOwnerArSummary(tenantId, processA)).source, "none");
});

test("T-F07a-REG/memory: a composição em memória declara a organização inteira, também nos envios", async () => {
  const service = createMemoryNotificationService();
  const queue = await service.listToNotify(actor, {});
  assert.deepEqual([queue.total, queue.items.length], [0, 0]);
  await assert.rejects(service.list(actor, processA), notFound);
  await assert.rejects(service.dispatchService!.list(actor, processA, randomUUID()), (error: unknown) => (error as { reason?: string }).reason === "notification_not_found");
});

test("T-F07a-COMPOSE: app, router, default e fábrica ligam o leitor canônico ao mesmo cliente, no serviço e nos envios", () => {
  const expressions = (file: string) => {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const found: { text: string; owner: string; args: string[] }[] = [];
    const defaults: string[] = [];
    const visit = (node: ts.Node, owner: string): void => {
      const name = ts.isFunctionDeclaration(node) && node.name ? node.name.text : owner;
      if (ts.isParameter(node) && node.initializer) defaults.push(`${node.name.getText(source)}=${node.initializer.getText(source)}`);
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const args = (node.arguments ?? []).map((arg) => arg.getText(source));
        found.push({ text: `${ts.isNewExpression(node) ? "new " : ""}${node.expression.getText(source)}`, owner: name, args });
      }
      ts.forEachChild(node, (child) => visit(child, name));
    };
    visit(source, "");
    return { found, defaults };
  };
  // O único argumento é o nome de quem registrou (8º parâmetro); os sete serviços seguem nos defaults.
  assert.deepEqual(
    expressions("src/app.ts").found.filter((item) => item.text === "createImpoundRouter").map((item) => item.args),
    [[...Array<string>(7).fill("undefined"), "resolveUserName"]],
    "o app monta o router sem trocar o serviço",
  );
  assert.ok(expressions("src/modules/impound/impound.routes.ts").defaults.includes("resolveNotificationService=createDefaultNotificationService"));

  const service = expressions("src/modules/impound/impound.notifications.service.ts").found;
  const within = (owner: string) => service.filter((item) => item.owner === owner);
  assert.ok(within("createDefaultNotificationService").some((item) => item.text === "createPrismaNotificationService"));
  assert.ok(within("createPrismaNotificationService").some((item) => item.text === "buildPrismaNotificationService" && item.args.join() === "prisma"));
  const builder = within("buildPrismaNotificationService");
  assert.equal(builder.filter((item) => item.text === "new RlsUserAccessScopeRepository").length, 1, "um leitor canônico só");
  const repositories = builder.filter((item) => /^new Rls\w+Repository$/.test(item.text));
  assert.equal(repositories.length, 7);
  assert.ok(repositories.every((item) => item.args.join() === "client"), "repositórios e leitor no mesmo cliente");
  for (const target of ["new NotificationService", "new NotificationDispatchService"]) {
    const constructed = builder.filter((item) => item.text === target);
    assert.equal(constructed.length, 1);
    assert.equal(constructed[0]!.args.at(-1), "scopeReader", `${target} recebe o leitor`);
  }
});
