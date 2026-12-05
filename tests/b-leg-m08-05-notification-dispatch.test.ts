// B-LEG-M08-05 — conserto do PR #738 (estudo da falha §4.1 e §4.2). Testes em memória que ficam VERMELHOS sem o
// conserto: a emissão e o envio nº 1 numa transação só (T-U1, T-U10, T-R7 pela rota) e um envio em aberto por
// pessoa, liberado depois do retorno (T-U5). O par no banco (T-D11, T-D12, T-D14, T-R7, T-R8) vive em
// `tests/b-leg-m08-05-notification-dispatch-db.test.ts`. Todo dado pessoal é sintético.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { InMemoryNotificationDispatchRepository } from "../src/modules/impound/impound.notification-dispatch.repository.js";
import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";
import { InMemoryNotificationRepository } from "../src/modules/impound/impound.notifications.repository.js";
import {
  NotificationService,
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { NotificationActorContext, ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";

const MS_PER_DAY = 86_400_000;

function actor(tenantId: string, userId: string = randomUUID()): NotificationActorContext {
  return { tenantId, userId, roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify"] };
}

// Processo em RECEPÇÃO (cadeia válida) no repositório de memória do impound.
async function makeProcess(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 40 * MS_PER_DAY);
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  return process.id;
}

// Pessoa sintética com endereço vigente e papel ativo no processo (repositórios de memória do runtime).
async function makeOwner(tenantId: string, processId: string, userId: string): Promise<{ roleId: string; partyId: string }> {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: "Pessoa Sintetica Conserto",
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Sintetica", city: "Cidade X", state: "SP" }],
    kinds: [],
    createdBy: userId,
    updatedBy: userId,
  });
  const role = await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: party.id,
    role: "OWNER",
    snapshot: { displayName: party.displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
    source: "test",
  });
  return { roleId: role.id, partyId: party.id };
}

async function dueOwnerNotification(
  repository: Pick<InMemoryNotificationRepository, "markDue">,
  tenantId: string,
  processId: string,
): Promise<ProcessNotification> {
  const result = await repository.markDue({
    tenantId,
    processId,
    kind: "OWNER_INITIAL",
    dueAt: new Date(Date.now() - 3 * MS_PER_DAY),
    occurredAt: new Date(Date.now() - 3 * MS_PER_DAY),
  });
  assert.ok(result.created && result.notification);
  return result.notification;
}

async function snapshot(service: NotificationService, tenantId: string, processId: string, notificationId: string, userId: string) {
  const impound = getMemoryImpoundRepositoryForTests();
  const notification = await getMemoryNotificationRepositoryForTests().findNotificationById(tenantId, notificationId);
  const process = await impound.findProcessById(tenantId, processId);
  const events = await impound.listEvents(tenantId, processId);
  const dispatches = await service.dispatchService!.list(actor(tenantId, userId), processId, notificationId);
  return {
    status: notification?.status,
    issuedAt: notification?.issuedAt,
    head: process?.custodySeqHead,
    events: events.length,
    dispatches: dispatches.length,
  };
}

test("T-U1 emitir com recipient_role_id cria o envio nº 1 com pessoa, papel, contato vigente e rótulo mascarado", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const service = createMemoryNotificationService();
  const processId = await makeProcess(tenantId);
  const owner = await makeOwner(tenantId, processId, userId);
  const notification = await dueOwnerNotification(getMemoryNotificationRepositoryForTests(), tenantId, processId);
  const issued = await service.issue(actor(tenantId, userId), processId, notification.id, {
    channel: "POSTAL",
    recipient_role_id: owner.roleId,
    ar_number: "AA 123456789 BR",
  });
  assert.equal(issued.status, "ISSUED");
  const rows = await service.dispatchService!.list(actor(tenantId, userId), processId, notification.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sequence, 1);
  assert.equal(rows[0].recipientPartyId, owner.partyId);
  assert.equal(rows[0].recipientRole, "OWNER");
  assert.ok(rows[0].recipientContactId, "o contato vigente foi gravado");
  assert.equal(rows[0].recipientLabel, "Proprietário · P. S. C.");
  assert.equal(rows[0].arNumber, "AA123456789BR");
  assert.equal(rows[0].channel, "POSTAL");
  assert.equal(rows[0].sentAt.getTime(), issued.issuedAt?.getTime());
});

test("T-U1 (falha injetada no dublê do envio) — a emissão inteira volta atrás: a notificação continua DUE e sem evento", async () => {
  resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  let attempts = 0;
  const failingDispatches = {
    create: async () => {
      attempts += 1;
      throw new Error("falha injetada na criação do envio");
    },
  };
  const repository = new InMemoryNotificationRepository(impound, failingDispatches);
  const processId = await makeProcess(tenantId);
  const notification = await dueOwnerNotification(repository, tenantId, processId);
  const eventsBefore = (await impound.listEvents(tenantId, processId)).length;
  const headBefore = (await impound.findProcessById(tenantId, processId))?.custodySeqHead;
  await assert.rejects(
    () =>
      repository.issue({
        tenantId,
        processId,
        notificationId: notification.id,
        channel: "POSTAL",
        issuedAt: new Date(),
        occurredAt: new Date(),
        firstDispatch: { recipientLabel: "Credor Sintetico" },
      }),
    /falha injetada/,
  );
  assert.equal(attempts, 1, "o envio foi tentado");
  const after = await repository.findNotificationById(tenantId, notification.id);
  assert.equal(after?.status, "DUE");
  assert.equal(after?.issuedAt, undefined);
  assert.equal((await impound.listEvents(tenantId, processId)).length, eventsBefore, "nenhum evento novo na cadeia");
  assert.equal((await impound.findProcessById(tenantId, processId))?.custodySeqHead, headBefore, "cabeça da cadeia igual");
});

test("T-U10 sem a porta do destinatário e com recipient_role_id → 503, nada gravado, notificação continua DUE", async () => {
  resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const repository = new InMemoryNotificationRepository(impound, new InMemoryNotificationDispatchRepository());
  const service = new NotificationService(repository);
  const processId = await makeProcess(tenantId);
  const notification = await dueOwnerNotification(repository, tenantId, processId);
  const eventsBefore = (await impound.listEvents(tenantId, processId)).length;
  await assert.rejects(
    () => service.issue(actor(tenantId), processId, notification.id, { channel: "POSTAL", recipient_role_id: randomUUID() }),
    (error: any) => error.statusCode === 503 && error.reason === "recipient_resolution_unavailable",
  );
  assert.equal((await repository.findNotificationById(tenantId, notification.id))?.status, "DUE");
  assert.equal((await impound.listEvents(tenantId, processId)).length, eventsBefore);
});

test("T-U5 novo envio: exige ISSUED; dispatch_open para a mesma pessoa (em qualquer papel); permitido depois do retorno; sequência 1, 2, 3", async () => {
  const tenant = randomUUID();
  const processId = randomUUID();
  const notificationId = randomUUID();
  const ownerRole = randomUUID();
  const buyerRole = randomUUID();
  const partyId = randomUUID();
  const contactId = randomUUID();
  let status: ProcessNotification["status"] = "DUE";
  const notifications = {
    findNotificationById: async (t: string, id: string) =>
      t === tenant && id === notificationId
        ? { id, tenantId: tenant, processId, kind: "OWNER_INITIAL", status, dueAt: new Date(), createdAt: new Date(), updatedAt: new Date() }
        : undefined,
    loadScheduleContext: async () => ({ status: "IN_YARD" }),
  } as any;
  // A mesma pessoa em dois papéis do processo (proprietário e comprador).
  const recipients = {
    resolve: async (_t: string, _p: string, roleId: string) =>
      roleId === ownerRole || roleId === buyerRole
        ? {
            partyId,
            role: roleId === ownerRole ? "OWNER" : "BUYER",
            roleLabel: "Papel",
            contactId,
            maskedLabel: "Papel · P. S.",
            hasAddress: true,
            addressIsCurrent: true,
          }
        : undefined,
  } as any;
  const service = new NotificationDispatchService(new InMemoryNotificationDispatchRepository(), notifications, recipients);
  const a = actor(tenant);
  const body = (role: string, day: number) => ({ channel: "POSTAL", recipient_role_id: role, sent_at: `2026-11-0${day}T12:00:00Z` });

  await assert.rejects(
    () => service.create(a, processId, notificationId, body(ownerRole, 1)),
    (error: any) => error.statusCode === 409 && error.reason === "not_issued",
  );
  status = "ISSUED";
  const first = await service.create(a, processId, notificationId, body(ownerRole, 1));
  assert.equal(first.dispatch.sequence, 1);
  await assert.rejects(
    () => service.create(a, processId, notificationId, body(ownerRole, 2)),
    (error: any) => error.statusCode === 409 && error.reason === "dispatch_open",
  );
  await assert.rejects(
    () => service.create(a, processId, notificationId, body(buyerRole, 2)),
    (error: any) => error.statusCode === 409 && error.reason === "dispatch_open",
    "é um envio em aberto por PESSOA, não por papel",
  );
  await service.recordReturn(a, processId, notificationId, first.dispatch.id, { returned_at: "2026-11-02T12:00:00Z", result: "WRONG_ADDRESS" });
  const second = await service.create(a, processId, notificationId, body(ownerRole, 3));
  assert.equal(second.dispatch.sequence, 2, "permitido depois do retorno");
  await service.void(a, processId, notificationId, second.dispatch.id, { reason: "AR digitado errado" });
  const third = await service.create(a, processId, notificationId, body(ownerRole, 4));
  assert.equal(third.dispatch.sequence, 3, "sequência sem buraco");
  const rows = await service.list(a, processId, notificationId);
  assert.deepEqual(rows.map((row) => row.sequence).sort(), [1, 2, 3]);
});

test("T-R7 pela rota (memória): emissão recusada → a notificação continua DUE, sem evento de cadeia e sem envio; a nova tentativa correta passa", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const service = createMemoryNotificationService();
  const processId = await makeProcess(tenantId);
  const owner = await makeOwner(tenantId, processId, userId);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createImpoundRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server address unavailable");
    const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "tenant_admin" };
    const issue = async (notificationId: string, body: unknown) => {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/notifications/${notificationId}/issue`,
        { method: "POST", headers, body: JSON.stringify(body) },
      );
      const json: any = await response.json().catch(() => undefined);
      return { status: response.status, reason: json?.error?.reason ?? json?.reason ?? "" };
    };
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, number, string]> = [
      ["(a) papel inexistente", { channel: "POSTAL", recipient_role_id: randomUUID() }, 404, "recipient_role_not_found"],
      ["(b) AR inválido", { channel: "POSTAL", recipient_role_id: owner.roleId, ar_number: "x".repeat(60) }, 400, "invalid_ar_number"],
      ["(c) papel + rótulo", { channel: "POSTAL", recipient_role_id: owner.roleId, recipient_label: "Credor Sintetico" }, 400, "recipient_conflict"],
      ["(d) client_action_id inválido", { channel: "POSTAL", client_action_id: "nao-uuid" }, 400, "invalid_uuid"],
    ];
    const notification = await dueOwnerNotification(getMemoryNotificationRepositoryForTests(), tenantId, processId);
    const before = await snapshot(service, tenantId, processId, notification.id, userId);
    assert.equal(before.status, "DUE");
    for (const [name, body, statusCode, reason] of cases) {
      const response = await issue(notification.id, body);
      assert.equal(`${response.status}:${response.reason}`, `${statusCode}:${reason}`, name);
      const after = await snapshot(service, tenantId, processId, notification.id, userId);
      assert.deepEqual(after, before, `${name}: nada mudou depois da recusa`);
    }
    const ok = await issue(notification.id, { channel: "POSTAL", recipient_role_id: owner.roleId, ar_number: "AA555555555BR" });
    assert.equal(ok.status, 200, "a nova tentativa correta passa");
    const final = await snapshot(service, tenantId, processId, notification.id, userId);
    assert.equal(final.status, "ISSUED");
    assert.equal(final.dispatches, 1);
    assert.equal(final.events, before.events + 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
