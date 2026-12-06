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

import { verifyChain } from "../src/modules/impound/impound.hashchain.js";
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
import { PartyService, getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";

const MS_PER_DAY = 86_400_000;

// Dublê da cadeia para os casos em que o processo é só um uuid (a notificação é um dublê): aceita o evento e não
// guarda nada. Os casos que provam a cadeia usam o repositório de memória do impound.
const semCadeia = { appendEvent: async () => ({}) as never };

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
    insertFirst: async () => {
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
  const repository = new InMemoryNotificationRepository(impound, new InMemoryNotificationDispatchRepository(impound));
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
    currentAddressContactIds: async () => new Map([[partyId, contactId]]),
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
  const service = new NotificationDispatchService(new InMemoryNotificationDispatchRepository(semCadeia), notifications, recipients);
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
    assert.equal(final.events, before.events + 2, "a emissão com envio encadeia `issued` e `dispatched` (E4.3)");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

// ── E4.3 — os eventos de cadeia dos envios (`dispatched`, `returned`, `dispatch_voided`) ─────────────────────
const DISPATCH_EVENT_KEYS = ["channel", "dispatchSeq", "event", "kind", "notificationId", "recipientRole", "sentAt"];

test("T-U12 cadeia dos envios (memória): emissão, novo envio, retorno e anulação encadeiam dispatched, returned e dispatch_voided, só com a lista permitida, e a cadeia continua válida", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const service = createMemoryNotificationService();
  const impound = getMemoryImpoundRepositoryForTests();
  const processId = await makeProcess(tenantId);
  const owner = await makeOwner(tenantId, processId, userId);
  const notification = await dueOwnerNotification(getMemoryNotificationRepositoryForTests(), tenantId, processId);
  const a = actor(tenantId, userId);
  const chained = async () =>
    (await impound.listEvents(tenantId, processId))
      .filter((event) => event.type === "NOTIFICATION")
      .map((event) => event.payload as Record<string, unknown>);
  const sentinels = {
    ar1: "AA111222333BR",
    ar2: "BB444555666BR",
    label: "Rotulo Digitado Sentinela",
    note: "Nota Sentinela Do Retorno",
    reason: "Motivo Sentinela Da Anulacao",
  };

  const baseline = (await chained()).length;
  await service.issue(a, processId, notification.id, {
    channel: "POSTAL",
    recipient_role_id: owner.roleId,
    ar_number: sentinels.ar1,
    issued_at: new Date(Date.now() - 3_600_000).toISOString(),
  });
  const dispatches = service.dispatchService!;
  const second = await dispatches.create(a, processId, notification.id, {
    channel: "IN_PERSON",
    recipient_label: sentinels.label,
    ar_number: sentinels.ar2,
  });
  const [first] = (await dispatches.list(a, processId, notification.id)).filter((row) => row.sequence === 1);
  const returnedAt = new Date(first.sentAt.getTime() + 1000);
  await dispatches.recordReturn(a, processId, notification.id, first.id, {
    returned_at: returnedAt.toISOString(),
    result: "OTHER",
    note: sentinels.note,
  });
  await dispatches.void(a, processId, notification.id, second.dispatch.id, { reason: sentinels.reason });

  const events = (await chained()).slice(baseline);
  assert.deepEqual(
    events.map((payload) => payload.event),
    ["issued", "dispatched", "dispatched", "returned", "dispatch_voided"],
    "um evento por ação, na ordem em que aconteceram",
  );
  const [, dispatchedFirst, dispatchedSecond, returned, voided] = events;
  assert.deepEqual(Object.keys(dispatchedFirst).sort(), DISPATCH_EVENT_KEYS, "dispatched do envio nº 1");
  assert.equal(dispatchedFirst.dispatchSeq, 1);
  assert.equal(dispatchedFirst.recipientRole, "OWNER");
  assert.equal(dispatchedFirst.kind, "OWNER_INITIAL");
  assert.equal(dispatchedFirst.notificationId, notification.id);
  assert.equal(dispatchedFirst.sentAt, first.sentAt.toISOString());
  assert.deepEqual(
    Object.keys(dispatchedSecond).sort(),
    DISPATCH_EVENT_KEYS.filter((key) => key !== "recipientRole"),
    "sem pessoa não há recipientRole",
  );
  assert.equal(dispatchedSecond.dispatchSeq, 2);
  assert.equal(dispatchedSecond.channel, "IN_PERSON");
  assert.deepEqual(Object.keys(returned).sort(), [...DISPATCH_EVENT_KEYS, "result", "returnedAt"].sort(), "returned");
  assert.equal(returned.dispatchSeq, 1);
  assert.equal(returned.result, "OTHER");
  assert.equal(returned.returnedAt, returnedAt.toISOString());
  assert.deepEqual(
    Object.keys(voided).sort(),
    DISPATCH_EVENT_KEYS.filter((key) => key !== "recipientRole"),
    "dispatch_voided",
  );
  assert.equal(voided.dispatchSeq, 2);

  // §2.8 — nada de nome, rótulo, AR, nota do retorno, motivo da anulação, id de pessoa nem organização na cadeia.
  const text = JSON.stringify(events);
  for (const [name, value] of Object.entries({ ...sentinels, name: "Pessoa Sintetica Conserto", party: owner.partyId, tenant: tenantId })) {
    assert.equal(text.includes(value), false, `sentinela ${name} fora da cadeia`);
  }

  const snap = await impound.readChainSnapshot(tenantId, processId);
  assert.ok(snap);
  assert.equal(snap.head.seq, snap.events.length, "a cabeça acompanha o último evento");
  assert.equal(
    verifyChain({ tenantId, processId, events: snap.events, head: snap.head, crossAnchors: snap.crossAnchors }).valid,
    true,
    "a cadeia do processo continua válida",
  );
});

// ── B-LEG-M08-05 fatia 21A (E4.21 Q1/Q2, E4.22 A3/A4/A6, R1.2, R2.1, R2.2) — a carta ao proprietário ──────────
// p.1 sempre do proprietário (OWNER ativo), p.2 do comprador (BUYER ativo); documento e telefone só no modo
// completo, auditados por pessoa aberta sem valor no log; sede da organização do ator no rodapé. Dado sintético.

// Dígitos verificadores calculados aqui: nenhum documento numérico fixo no repositório.
function cpfFrom(base9: string): string {
  const digit = (s: string) => {
    const sum = [...s].reduce((acc, d, i) => acc + Number(d) * (s.length + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const d1 = digit(base9);
  return `${base9}${d1}${digit(`${base9}${d1}`)}`;
}
const CPF = cpfFrom("100200300");
const CPF_FMT = `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`;
const CPF2 = cpfFrom("100200301");
const CPF2_FMT = `${CPF2.slice(0, 3)}.${CPF2.slice(3, 6)}.${CPF2.slice(6, 9)}-${CPF2.slice(9)}`;

type PersonSpec = {
  readonly role: "OWNER" | "BUYER" | "DRIVER" | "ATTORNEY" | "PAYER";
  readonly name: string;
  readonly street: string;
  readonly document?: string;
  readonly confirmed?: boolean;
  readonly phone?: string;
};
async function makePerson(tenantId: string, processId: string, userId: string, spec: PersonSpec) {
  const parties = getMemoryPartyRepositoryForTests();
  const party = await parties.create({
    tenantId,
    kind: "PERSON",
    displayName: spec.name,
    documentType: spec.document ? "CPF" : "NONE",
    documentKey: spec.document,
    identityConfidence: spec.confirmed === false ? "PROVISIONAL" : "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [
      { kind: "ADDRESS", source: "test", street: spec.street, number: "1", neighborhood: "Bairro Sintetico", city: "Cidade X", state: "SP", postalCode: "00000-001" },
      ...(spec.phone ? [{ kind: "PHONE" as const, source: "test", phone: spec.phone }] : []),
    ],
    kinds: [],
    createdBy: userId,
    updatedBy: userId,
  });
  const role = await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: party.id,
    role: spec.role,
    snapshot: { displayName: party.displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
    source: "test",
  });
  const contactId = party.contacts.find((c) => c.kind === "ADDRESS")!.id;
  return { roleId: role.id, partyId: party.id, contactId };
}

// Rota real (memória) com as permissões pedidas em `x-permissions` (interseção com as do papel).
async function withLetterRoute(fn: (call: (tenantId: string, userId: string, processId: string, notificationId: string, body: unknown, personal: boolean) => Promise<{ status: number; json: any }>) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createImpoundRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server address unavailable");
    await fn(async (tenantId, userId, processId, notificationId, body, personal) => {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/notifications/${notificationId}/letter`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": tenantId,
            "x-user-id": userId,
            "x-role": "tenant_admin",
            "x-permissions": personal ? "impound:read,impound:notify,parties:read_personal" : "impound:read,impound:notify",
          },
          body: JSON.stringify(body),
        },
      );
      return { status: response.status, json: await response.json().catch(() => undefined) };
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

// Processo com notificação EMITIDA e envio nº 1 à pessoa `to` (contato opcional); devolve o id do envio.
async function issuedTo(tenantId: string, userId: string, processId: string, to: { roleId: string; contactId?: string }) {
  const service = createMemoryNotificationService();
  const notification = await dueOwnerNotification(getMemoryNotificationRepositoryForTests(), tenantId, processId);
  await service.issue(actor(tenantId, userId), processId, notification.id, {
    channel: "POSTAL",
    recipient_role_id: to.roleId,
    ...(to.contactId ? { recipient_contact_id: to.contactId } : {}),
  });
  const [dispatch] = await service.dispatchService!.list(actor(tenantId, userId), processId, notification.id);
  return { service, notificationId: notification.id, dispatchId: dispatch!.id };
}

function accessesOf(tenantId: string) {
  return getMemoryPartyRepositoryForTests().accesses.filter((row) => row.tenantId === tenantId);
}

function reset() {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  getMemoryPartyRepositoryForTests().reset();
  getMemoryProcessPartyRoleRepositoryForTests().reset?.();
}

test("T-E421-Q1 documento e telefone só no DTO da carta, auditados por pessoa com classe e propósito, sem valores no log", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Sintetica Q1", street: "Rua Q1", document: CPF, phone: "(00) 90000-0001" });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  await withLetterRoute(async (call) => {
    const response = await call(tenantId, userId, processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
    assert.equal(response.status, 200);
    const data = response.json.data;
    assert.deepEqual(Object.keys(data).sort(), ["buyer", "issuer", "marks", "recipient", "restricted", "source"]);
    assert.deepEqual(Object.keys(data.recipient).sort(), ["address", "documentNumber", "documentType", "hasAddress", "label", "name", "phone", "roleLabel"]);
    assert.equal(data.recipient.name, "Dona Sintetica Q1");
    assert.equal(data.recipient.documentType, "CPF");
    assert.equal(data.recipient.documentNumber, CPF_FMT);
    assert.equal(data.recipient.phone, "(00) 90000-0001");
    assert.equal(JSON.stringify(data).includes(owner.partyId), false, "sem id de pessoa");
    assert.equal(JSON.stringify(data).includes(tenantId), false, "sem tenant_id");
  });
  const logs = accessesOf(tenantId);
  assert.equal(logs.length, 1, "uma pessoa aberta, um registro");
  assert.deepEqual(
    { partyId: logs[0]!.partyId, actorId: logs[0]!.actorId, fieldClass: logs[0]!.fieldClass, purpose: logs[0]!.purpose },
    { partyId: owner.partyId, actorId: userId, fieldClass: "NOTIFICATION_LETTER_PERSONAL", purpose: "print_notification_letter" },
  );
  const logText = JSON.stringify(logs);
  for (const value of [CPF, CPF_FMT, "90000-0001", "Dona Sintetica", "Rua Q1"]) assert.equal(logText.includes(value), false, `log sem valor: ${value}`);
});

test("T-E421-Q1 documento não confirmado ou inválido e telefone ausente não saem", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dono Provisorio", street: "Rua P", document: CPF, confirmed: false });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  const letter = await sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
  assert.equal(letter.recipient.documentType, null);
  assert.equal(letter.recipient.documentNumber, null);
  assert.equal(letter.recipient.phone, null);
  reset();
  const t2 = randomUUID();
  const p2 = await makeProcess(t2);
  const invalid = await makePerson(t2, p2, userId, { role: "OWNER", name: "Dono Invalido", street: "Rua I", document: `${CPF.slice(0, 10)}${(Number(CPF[10]) + 1) % 10}` });
  const sent2 = await issuedTo(t2, userId, p2, invalid);
  const letter2 = await sent2.service.dispatchService!.letter(actor(t2, userId), p2, sent2.notificationId, { dispatch_id: sent2.dispatchId }, true);
  assert.equal(letter2.recipient.documentNumber, null, "CPF com dígito errado não imprime");
});

test("T-E421-Q1 restrictedReason presente sem PII", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Restrita", street: "Rua R", document: CPF, phone: "(00) 90000-0002" });
  await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Restrito", street: "Rua CR", document: CPF2 });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  await withLetterRoute(async (call) => {
    const response = await call(tenantId, userId, processId, sent.notificationId, { dispatch_id: sent.dispatchId }, false);
    assert.equal(response.status, 200);
    const data = response.json.data;
    assert.equal(data.restricted, true);
    assert.equal(data.restrictedReason, "personal_data_permission_required");
    assert.deepEqual(
      [data.recipient.name, data.recipient.address, data.recipient.documentType, data.recipient.documentNumber, data.recipient.phone, data.buyer],
      [null, null, null, null, null, null],
    );
    const text = JSON.stringify(data);
    for (const value of ["Dona Restrita", "Comprador Restrito", "Rua R", CPF, CPF_FMT, CPF2, CPF2_FMT, "90000-0002"]) assert.equal(text.includes(value), false, `sem PII: ${value}`);
  });
  assert.equal(accessesOf(tenantId).length, 0, "modo restrito não abre nem audita pessoa");
});

test("T-E421-Q1 falha de auditoria → 503 sem dado", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Auditoria", street: "Rua A", document: CPF });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  const parties = getMemoryPartyRepositoryForTests();
  const original = parties.logAccess.bind(parties);
  parties.logAccess = async () => {
    throw new Error("log indisponível");
  };
  try {
    await withLetterRoute(async (call) => {
      const response = await call(tenantId, userId, processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
      assert.equal(response.status, 503);
      assert.equal(response.json?.error?.reason ?? response.json?.reason, "recipient_access_log_failed");
      const text = JSON.stringify(response.json);
      for (const value of ["Dona Auditoria", "Rua A", CPF, CPF_FMT]) assert.equal(text.includes(value), false, `503 sem PII: ${value}`);
    });
  } finally {
    parties.logAccess = original;
  }
});

test("T-E421-Q1 sede oficial do tenant do ator, sem fallback de cobrança", async () => {
  reset();
  const parties = getMemoryPartyRepositoryForTests();
  const userId = randomUUID();
  const seat = async (tenantId: string, tag: string) => {
    const party = await parties.create({
      tenantId,
      kind: "COMPANY",
      displayName: `Sede ${tag}`,
      documentType: "NONE",
      identityConfidence: "CONFIRMED",
      isActive: true,
      documents: [],
      contacts: [
        { kind: "ADDRESS", source: "test", street: `Rua Sede ${tag}`, number: "9", neighborhood: "Centro", city: `Cidade ${tag}`, state: "PR", postalCode: "00000-009" },
        { kind: "PHONE", source: "test", phone: `(00) 3000-000${tag}` },
        { kind: "EMAIL", source: "test", email: `sede${tag}@exemplo.test` },
      ],
      kinds: [],
      createdBy: userId,
      updatedBy: userId,
    });
    assert.equal(await parties.linkLegalParty(tenantId, party.id, { type: "ORGANIZATION" }), true);
  };
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  await seat(tenantA, "1");
  await seat(tenantB, "2");
  const processA = await makeProcess(tenantA);
  const ownerA = await makePerson(tenantA, processA, userId, { role: "OWNER", name: "Dono Sede", street: "Rua D" });
  const sentA = await issuedTo(tenantA, userId, processA, ownerA);
  for (const personal of [true, false]) {
    const letter = await sentA.service.dispatchService!.letter(actor(tenantA, userId), processA, sentA.notificationId, { dispatch_id: sentA.dispatchId }, personal);
    assert.deepEqual(letter.issuer.footer, {
      address: "Rua Sede 1, 9 - Centro - Cidade 1-PR - CEP: 00000-009",
      phone: "(00) 3000-0001",
      email: "sede1@exemplo.test",
    }, "rodapé = sede da organização do ator, nunca da outra");
  }
  // Organização sem pessoa jurídica vinculada: rótulos com valor vazio, sem cair em outra fonte.
  const tenantC = randomUUID();
  const processC = await makeProcess(tenantC);
  const ownerC = await makePerson(tenantC, processC, userId, { role: "OWNER", name: "Dono Sem Sede", street: "Rua E" });
  const sentC = await issuedTo(tenantC, userId, processC, ownerC);
  const letterC = await sentC.service.dispatchService!.letter(actor(tenantC, userId), processC, sentC.notificationId, { dispatch_id: sentC.dispatchId }, true);
  assert.deepEqual(letterC.issuer.footer, { address: "", phone: "", email: "" });
});

test("T-E421-Q2 envio ao comprador preserva proprietário p.1 e comprador p.2", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Pagina Um", street: "Rua Dona", document: CPF, phone: "(00) 90000-0003" });
  const buyer = await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Pagina Dois", street: "Rua Comprador", document: CPF2 });
  const sent = await issuedTo(tenantId, userId, processId, buyer);
  const letter = await sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
  assert.equal(letter.recipient.name, "Dona Pagina Um", "p.1 é do proprietário, não do destinatário do envio");
  assert.equal(letter.recipient.address?.street, "Rua Dona");
  assert.equal(letter.recipient.phone, "(00) 90000-0003");
  assert.equal(letter.buyer?.name, "Comprador Pagina Dois");
  assert.equal(letter.buyer?.address?.street, "Rua Comprador");
  assert.equal(letter.buyer?.documentNumber, CPF2_FMT);
  assert.deepEqual(new Set(accessesOf(tenantId).map((row) => row.partyId)), new Set([owner.partyId, buyer.partyId]), "cada pessoa aberta é auditada");
});

test("T-E421-Q2 comprador sem Fone", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Fone", street: "Rua F" });
  await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Fone", street: "Rua CF", phone: "(00) 90000-0004" });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  const letter = await sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
  assert.deepEqual(Object.keys(letter.buyer ?? {}).sort(), ["address", "documentNumber", "documentType", "name", "roleLabel"], "chaves exatas do comprador no serviço");
  await withLetterRoute(async (call) => {
    const response = await call(tenantId, userId, processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
    assert.deepEqual(Object.keys(response.json.data.buyer).sort(), ["address", "documentNumber", "documentType", "name", "roleLabel"], "chaves exatas do comprador no DTO");
    assert.equal(JSON.stringify(response.json.data.buyer).includes("90000-0004"), false);
  });
});

test("T-E421-Q2 endereço da p.1 é o vigente do proprietário quando o envio é ao comprador", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Mudou", street: "Rua Antiga" });
  // O endereço novo entra como vigente e o antigo fica ANTES na lista, não vigente.
  await getMemoryPartyRepositoryForTests().update({
    tenantId,
    partyId: owner.partyId,
    contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Nova Vigente", city: "Cidade X", state: "SP" }],
    updatedBy: userId,
  });
  const buyer = await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Envelope", street: "Rua Envelope" });
  const sent = await issuedTo(tenantId, userId, processId, buyer);
  const letter = await sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
  assert.equal(letter.recipient.address?.street, "Rua Nova Vigente");
  assert.ok(accessesOf(tenantId).some((row) => row.partyId === owner.partyId), "o proprietário aberto é auditado");
});

test("T-E421-Q2 p.2 usa o contato do envio quando o comprador é o destinatário", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Envio", street: "Rua Dona Envio" });
  const buyer = await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Dois Enderecos", street: "Rua Do Envio" });
  // Endereço novo vigente; o envio foi ao contato ANTERIOR (o escolhido pelo operador).
  await getMemoryPartyRepositoryForTests().update({
    tenantId,
    partyId: buyer.partyId,
    contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Vigente Nao Usada" }],
    updatedBy: userId,
  });
  // O envio nº 1 foi ao contato ANTERIOR do comprador (o escolhido pelo operador, não o vigente).
  const sent = await issuedTo(tenantId, userId, processId, buyer);
  const letter = await sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
  assert.equal(letter.buyer?.address?.street, "Rua Do Envio", "p.2 usa o contato do envio da destinatária");
  assert.equal(letter.recipient.address?.street, "Rua Dona Envio");
});

test("T-E421-Q2 envio a DRIVER/ATTORNEY/PAYER mantém a carta do proprietário", async () => {
  for (const role of ["DRIVER", "ATTORNEY", "PAYER"] as const) {
    reset();
    const tenantId = randomUUID();
    const userId = randomUUID();
    const processId = await makeProcess(tenantId);
    const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Carta Unica", street: "Rua Dona Unica" });
    const buyer = await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Carta Unica", street: "Rua Comprador Unica" });
    const other = await makePerson(tenantId, processId, userId, { role, name: `Destinatario ${role}`, street: `Rua ${role}` });
    const sent = await issuedTo(tenantId, userId, processId, other);
    const letter = await sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
    assert.equal(letter.recipient.name, "Dona Carta Unica", `${role}: p.1 do proprietário`);
    assert.equal(letter.recipient.address?.street, "Rua Dona Unica", `${role}: endereço vigente do proprietário`);
    assert.equal(letter.buyer?.name, "Comprador Carta Unica", `${role}: p.2 do comprador`);
    assert.equal(JSON.stringify(letter).includes(`Destinatario ${role}`), false, `${role}: nome da destinatária não vai à carta`);
    const audited = new Set(accessesOf(tenantId).map((row) => row.partyId));
    assert.deepEqual(audited, new Set([owner.partyId, buyer.partyId]), `${role}: auditoria recai no proprietário e no comprador`);
    const [dispatch] = await sent.service.dispatchService!.list(actor(tenantId, userId), processId, sent.notificationId);
    assert.equal(dispatch!.recipientPartyId, other.partyId, `${role}: o envio registra a destinatária`);
    assert.equal(dispatch!.recipientContactId, other.contactId, `${role}: e o endereço do envelope`);
  }
});

test("T-E421-Q2 sem comprador uma página; comprador encerrado, de outra organização, ambíguo ou auditoria falha → sem vazamento", async () => {
  reset();
  const userId = randomUUID();
  const tenantId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Isolada", street: "Rua Isolada" });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  const letter = () => sent.service.dispatchService!.letter(actor(tenantId, userId), processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
  assert.equal((await letter()).buyer, null, "sem BUYER → uma página");
  // Comprador encerrado não entra.
  const ended = await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Encerrado", street: "Rua Encerrada" });
  const roles = getMemoryProcessPartyRoleRepositoryForTests();
  await roles.end(tenantId, ended.roleId, userId);
  assert.equal((await letter()).buyer, null, "BUYER encerrado não vira p.2");
  // Comprador de outra organização no MESMO id de processo não aparece.
  const otherTenant = randomUUID();
  await makePerson(otherTenant, processId, userId, { role: "BUYER", name: "Comprador Outra Org", street: "Rua Outra Org" });
  const afterOther = await letter();
  assert.equal(afterOther.buyer, null);
  assert.equal(JSON.stringify(afterOther).includes("Outra Org"), false);
  // Um comprador ativo cuja auditoria falha: 503 sem dado de ninguém.
  const one = await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Ativo Um", street: "Rua Um" });
  const parties = getMemoryPartyRepositoryForTests();
  const original = parties.logAccess.bind(parties);
  parties.logAccess = async (input) => {
    if (input.partyId === one.partyId) throw new Error("log indisponível");
    return original(input);
  };
  try {
    await assert.rejects(letter(), (error: any) => error.statusCode === 503 && error.reason === "recipient_access_log_failed" && !String(error.message).includes("Comprador"));
  } finally {
    parties.logAccess = original;
  }
  // Dois compradores ativos: erro sem dado de ninguém.
  const before = accessesOf(tenantId).length;
  await makePerson(tenantId, processId, userId, { role: "BUYER", name: "Comprador Ativo Dois", street: "Rua Dois" });
  await assert.rejects(letter(), (error: any) => error.statusCode === 409 && error.reason === "letter_role_ambiguous" && !String(error.message).includes("Comprador"));
  assert.equal(accessesOf(tenantId).length, before, "papel ambíguo não abre nem audita ninguém");
});

// ── Emenda 4, E4.11 passo 4 — F9 (`addressIsCurrent` calculado na leitura) e F10 (anular duas vezes → 409) ──
test("T-U6 anular: motivo obrigatório; a linha fica; o envio anulado sai do resumo de entrega e do resumo do AR; anular duas vezes e retorno em envio anulado → 409 dispatch_voided", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Sintetica Anulacao", street: "Rua Anulacao" });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  const a = actor(tenantId, userId);
  const dispatches = sent.service.dispatchService!;
  const [first] = await dispatches.list(a, processId, sent.notificationId);
  await dispatches.recordReturn(a, processId, sent.notificationId, first!.id, { returned_at: first!.sentAt.toISOString(), result: "DELIVERED" });
  const second = (
    await dispatches.create(a, processId, sent.notificationId, { channel: "POSTAL", recipient_role_id: owner.roleId, ar_number: "CC777888999BR" })
  ).dispatch;
  await dispatches.recordReturn(a, processId, sent.notificationId, second.id, { returned_at: second.sentAt.toISOString(), result: "ABSENT" });

  const before = await dispatches.summary(tenantId, processId, sent.notificationId);
  assert.deepEqual(
    { count: before.dispatchCount, open: before.openDispatches, last: before.lastResult, undelivered: before.returnedUndelivered },
    { count: 2, open: 0, last: "ABSENT", undelivered: true },
  );
  const arBefore = await dispatches.getOwnerArSummary(tenantId, processId);
  assert.deepEqual({ source: arBefore.source, last: arBefore.lastResult, ar: arBefore.arNumber }, { source: "dispatch", last: "ABSENT", ar: "CC777888999BR" });

  // Motivo obrigatório: nada muda.
  for (const body of [{}, { reason: "" }, { reason: "   " }])
    await assert.rejects(
      () => dispatches.void(a, processId, sent.notificationId, second.id, body),
      (error: any) => error.statusCode === 400 && error.reason === "reason_required",
    );
  assert.equal((await dispatches.list(a, processId, sent.notificationId)).find((row) => row.id === second.id)?.voidedAt, undefined);

  const voided = await dispatches.void(a, processId, sent.notificationId, second.id, { reason: "Registro lancado na notificacao errada" });
  assert.ok(voided.voidedAt);
  // A linha fica (com quem anulou e o motivo), mas sai dos resumos.
  const rows = await dispatches.list(a, processId, sent.notificationId);
  assert.equal(rows.length, 2, "a linha anulada continua na trilha");
  const kept = rows.find((row) => row.id === second.id)!;
  assert.deepEqual(
    { voided: Boolean(kept.voidedAt), by: kept.voidedBy, reason: kept.voidReason, result: kept.result },
    { voided: true, by: userId, reason: "Registro lancado na notificacao errada", result: "ABSENT" },
  );
  const after = await dispatches.summary(tenantId, processId, sent.notificationId);
  assert.deepEqual(
    { count: after.dispatchCount, open: after.openDispatches, last: after.lastResult, undelivered: after.returnedUndelivered },
    { count: 1, open: 0, last: "DELIVERED", undelivered: false },
    "o envio anulado não conta no resumo de entrega",
  );
  const arAfter = await dispatches.getOwnerArSummary(tenantId, processId);
  assert.deepEqual(
    { source: arAfter.source, last: arAfter.lastResult, ar: arAfter.arNumber },
    { source: "dispatch", last: "DELIVERED", ar: undefined },
    "o envio anulado não conta no resumo do AR",
  );

  // Anular duas vezes → 409 dispatch_voided (F10); retorno em envio anulado → 409 dispatch_voided.
  await assert.rejects(
    () => dispatches.void(a, processId, sent.notificationId, second.id, { reason: "De novo" }),
    (error: any) => error.statusCode === 409 && error.reason === "dispatch_voided",
  );
  const third = (await dispatches.create(a, processId, sent.notificationId, { channel: "POSTAL", recipient_role_id: owner.roleId })).dispatch;
  await dispatches.void(a, processId, sent.notificationId, third.id, { reason: "Envio que nao saiu" });
  await assert.rejects(
    () => dispatches.recordReturn(a, processId, sent.notificationId, third.id, { returned_at: third.sentAt.toISOString(), result: "DELIVERED" }),
    (error: any) => error.statusCode === 409 && error.reason === "dispatch_voided",
  );
  const final = (await dispatches.list(a, processId, sent.notificationId)).find((row) => row.id === third.id)!;
  assert.equal(final.returnedAt, undefined, "o envio anulado não recebe retorno");
});

test("T-U7 endereço corrigido: a carta do envio nº 1 devolve o endereço usado naquele envio; o nº 2 aponta o novo; addressIsCurrent é calculado na leitura (falso no nº 1, verdadeiro no nº 2)", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId, { role: "OWNER", name: "Dona Sintetica Endereco", street: "Rua Antiga Sentinela X" });
  const sent = await issuedTo(tenantId, userId, processId, owner);
  const a = actor(tenantId, userId);
  const dispatches = sent.service.dispatchService!;
  const [first] = await dispatches.list(a, processId, sent.notificationId);
  assert.equal(first!.recipientContactId, owner.contactId, "o envio nº 1 aponta o endereço X");
  assert.equal(first!.addressIsCurrent, true, "antes da correção, X é o endereço vigente");

  // A correção do cadastro (o serviço por trás do PATCH de pessoas): X deixa de ser vigente e nasce Y.
  const updated = await new PartyService(getMemoryPartyRepositoryForTests()).update(
    { tenantId, userId, roles: ["tenant_admin"], permissions: ["parties:update"] } as any,
    owner.partyId,
    { contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Nova Sentinela Y", number: "2", city: "Cidade X", state: "SP" }] },
  );
  const newContact = updated.contacts.find((c) => c.kind === "ADDRESS" && c.isCurrent)!;
  assert.notEqual(newContact.id, owner.contactId);

  await withLetterRoute(async (call) => {
    const letter = await call(tenantId, userId, processId, sent.notificationId, { dispatch_id: sent.dispatchId }, true);
    assert.equal(letter.status, 200);
    assert.equal(letter.json.data.recipient.address.street, "Rua Antiga Sentinela X", "a carta já enviada continua apontando o endereço usado");
    assert.equal(JSON.stringify(letter.json).includes("Rua Nova Sentinela Y"), false);
  });

  await dispatches.recordReturn(a, processId, sent.notificationId, first!.id, { returned_at: first!.sentAt.toISOString(), result: "WRONG_ADDRESS" });
  const second = (await dispatches.create(a, processId, sent.notificationId, { channel: "POSTAL", recipient_role_id: owner.roleId })).dispatch;
  assert.equal(second.recipientContactId, newContact.id, "o envio nº 2 aponta o endereço Y");
  assert.equal(second.addressIsCurrent, true);

  const rows = await dispatches.list(a, processId, sent.notificationId);
  assert.deepEqual(
    rows.map((row) => [row.sequence, row.addressIsCurrent]).sort(),
    [
      [1, false],
      [2, true],
    ],
    "addressIsCurrent: falso no nº 1 (endereço corrigido depois do envio), verdadeiro no nº 2",
  );
  await withLetterRoute(async (call) => {
    const letter = await call(tenantId, userId, processId, sent.notificationId, { dispatch_id: second.id }, true);
    assert.equal(letter.json.data.recipient.address.street, "Rua Nova Sentinela Y");
  });
});
