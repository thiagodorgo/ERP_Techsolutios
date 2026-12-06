// B-LEG-M08-05 (Emenda 4, E4.6) — os envios de notificação PELA ROTA, em memória. O par no banco vive em
// `tests/b-leg-m08-05-notification-dispatch-db.test.ts`. Cada caso começa pelo identificador do plano.
// Sem sleep, retry nem skip. Todo dado pessoal é sintético.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";

const MS_PER_DAY = 86_400_000;

const app = express();
app.use(express.json());
app.use("/api/v1", createImpoundRouter());
const server = app.listen(0, "127.0.0.1");
const listening = new Promise<void>((resolve) => server.once("listening", () => resolve()));
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

type Headers = Record<string, string>;
type Reply = { status: number; json: any; reason: string; text: string };

async function call(method: string, urlPath: string, headers: Headers, body?: unknown): Promise<Reply> {
  await listening;
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, json, reason: json?.error?.reason ?? json?.reason ?? "", text };
}

// Ator do modo memória (cabeçalhos do contrato local). `permissions` troca o conjunto do papel por uma lista exata.
function headersFor(tenantId: string, userId: string, options: { role?: string; permissions?: readonly string[] } = {}): Headers {
  const headers: Headers = {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-role": options.role ?? "tenant_admin",
  };
  if (options.permissions) headers["x-permissions"] = options.permissions.join(",");
  return headers;
}

// Processo em RECEPÇÃO (cadeia válida) no repositório de memória do impound.
async function makeProcess(tenantId: string, plate?: string): Promise<string> {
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
    ...(plate ? { vehiclePlate: plate } : {}),
  } as Parameters<typeof impound.openFromRemovalAtomic>[0]);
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

// Pessoa sintética com endereço vigente e papel ativo no processo.
async function makePerson(
  tenantId: string,
  processId: string,
  userId: string,
  role: "OWNER" | "BUYER" | "DRIVER" = "OWNER",
  name = "Pessoa Sintetica Rota",
  street = "Rua Sintetica Antiga",
): Promise<{ roleId: string; partyId: string }> {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: name,
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [{ kind: "ADDRESS", source: "test", street, city: "Cidade X", state: "SP" }],
    kinds: [],
    createdBy: userId,
    updatedBy: userId,
  });
  const created = await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: party.id,
    role,
    snapshot: { displayName: party.displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
    source: "test",
  });
  return { roleId: created.id, partyId: party.id };
}

async function dueNotification(
  tenantId: string,
  processId: string,
  kind: ProcessNotification["kind"] = "OWNER_INITIAL",
): Promise<ProcessNotification> {
  const result = await getMemoryNotificationRepositoryForTests().markDue({
    tenantId,
    processId,
    kind,
    dueAt: new Date(Date.now() - 3 * MS_PER_DAY),
    occurredAt: new Date(Date.now() - 3 * MS_PER_DAY),
  });
  assert.ok(result.created && result.notification);
  return result.notification;
}

function reset(): void {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
}

const base = (processId: string, notificationId: string) => `/impound-processes/${processId}/notifications/${notificationId}`;
const itemsOf = (reply: Reply): any[] => reply.json?.items ?? reply.json?.data?.items ?? reply.json?.data ?? [];
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

// ── T-U14 — falha no evento da cadeia: a escrita não fica (E4.3; E4.14, C2-1) ───────────────────────────────
test("T-U14 falha injetada no appendEvent da memória, pela rota: novo envio, retorno e anulação não deixam linha nem evento; sem a falha, a mesma chamada passa", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const headers = headersFor(tenantId, userId);
  const impound = getMemoryImpoundRepositoryForTests();
  const processId = await makeProcess(tenantId);
  const owner = await makePerson(tenantId, processId, userId);
  const notification = await dueNotification(tenantId, processId);
  const root = base(processId, notification.id);
  const issued = await call("POST", `${root}/issue`, headers, { channel: "POSTAL", recipient_role_id: owner.roleId, issued_at: hoursAgo(48) });
  assert.equal(issued.status, 200, issued.text);

  // Dublê do `appendEvent`: lança só para o processo marcado e só enquanto armado.
  const original = impound.appendEvent.bind(impound);
  let armed = false;
  let thrown = 0;
  impound.appendEvent = (async (input: Parameters<typeof original>[0]) => {
    if (armed && input.processId === processId) {
      thrown += 1;
      throw new Error("m0805_injected_append_failure");
    }
    return original(input);
  }) as typeof impound.appendEvent;

  const picture = async () => ({
    rows: itemsOf(await call("GET", `${root}/dispatches`, headers)),
    events: (await impound.listEvents(tenantId, processId)).map((event) => [event.seq, event.type, JSON.stringify(event.payload)]),
    head: (await impound.findProcessById(tenantId, processId))?.custodySeqHead,
  });

  try {
    const steps: ReadonlyArray<{ name: string; event: string; ok: number; run: () => Promise<Reply> }> = [
      {
        name: "novo envio",
        event: "dispatched",
        ok: 201,
        run: () => call("POST", `${root}/dispatches`, headers, { channel: "POSTAL", recipient_label: "Credor Sintetico", sent_at: hoursAgo(24) }),
      },
      {
        name: "retorno",
        event: "returned",
        ok: 200,
        run: async () => {
          const first = (await picture()).rows.find((row) => row.sequence === 1);
          return call("POST", `${root}/dispatches/${first.id}/return`, headers, { returned_at: hoursAgo(12), result: "ABSENT" });
        },
      },
      {
        name: "anulação",
        event: "dispatch_voided",
        ok: 200,
        run: async () => {
          const second = (await picture()).rows.find((row) => row.sequence === 2);
          return call("POST", `${root}/dispatches/${second.id}/void`, headers, { reason: "Registro duplicado" });
        },
      },
    ];
    for (const step of steps) {
      const before = await picture();
      armed = true;
      const before_thrown = thrown;
      const failed = await step.run();
      armed = false;
      assert.equal(thrown, before_thrown + 1, `${step.name}: a falha injetada foi alcançada`);
      // O tratador de rotas do sistema responde erro não classificado como 400 `invalid_request` (medido); o que
      // este caso trava é: a resposta é de erro e nada ficou gravado.
      assert.ok(failed.status >= 400, `${step.name}: a rota responde erro (veio ${failed.status})`);
      assert.deepEqual(await picture(), before, `${step.name}: linhas, campos, eventos e cabeça iguais aos de antes`);
      // Controle positivo: sem a falha, a mesma chamada passa e grava exatamente 1 evento.
      const passed = await step.run();
      assert.equal(passed.status, step.ok, `${step.name} sem a falha: ${passed.text}`);
      const after = await picture();
      assert.equal(after.events.length, before.events.length + 1, `${step.name}: exatamente 1 evento novo`);
      assert.equal(JSON.parse(after.events.at(-1)![2]).event, step.event);
      assert.notDeepEqual(after.rows, before.rows, `${step.name}: a linha mudou`);
    }
  } finally {
    impound.appendEvent = original as typeof impound.appendEvent;
  }
});

// ── T-U13 — filtro `delivery` e `deliveryCounts` da trilha (E4.5) ──────────────────────────────────────────
// Os sete casos do plano, um processo por caso (placas TUA0001…TUA0007):
//   1 sem envio (ainda devida) · 2 um envio em aberto · 3 último DELIVERED · 4 último ABSENT ·
//   5 último ABSENT, mas anulado, com o anterior DELIVERED · 6 em aberto para um destinatário e REFUSED para outro ·
//   7 envio nº 2 com sent_at ANTERIOR ao do nº 1, com o nº 1 REFUSED e o nº 2 em aberto.
// Todos emitidos (OWNER_INITIAL), menos o caso 1. Mais um edital complementar (outro tipo) com envio em aberto no processo do caso 2, para o filtro por tipo.
async function seedDeliveryCases(tenantId: string, userId: string, headers: Headers) {
  const post = async (urlPath: string, body: unknown, expected: number) => {
    const reply = await call("POST", urlPath, headers, body);
    assert.equal(reply.status, expected, `${urlPath}: ${reply.text}`);
    return reply.json?.data;
  };
  const ids: Record<string, string> = {};
  const roots: Record<string, string> = {};
  for (let index = 1; index <= 7; index += 1) {
    const processId = await makeProcess(tenantId, `TUA000${index}`);
    const notification = await dueNotification(tenantId, processId);
    ids[`c${index}`] = notification.id;
    roots[`c${index}`] = base(processId, notification.id);
    if (index === 2) {
      const edict = await dueNotification(tenantId, processId, "COMPLEMENTARY_EDICT");
      ids.edict = edict.id;
      roots.edict = base(processId, edict.id);
    }
  }
  const issue = (key: string, _withDispatch: true, note?: string) =>
    post(`${roots[key]}/issue`, { channel: "POSTAL", issued_at: hoursAgo(72), recipient_label: "Destinatario Sintetico Um", ...(note ? { note } : {}) }, 200);
  const firstOf = async (key: string) => itemsOf(await call("GET", `${roots[key]}/dispatches`, headers)).find((row) => row.sequence === 1);
  const ret = (key: string, dispatchId: string, result: string, hours: number) =>
    post(`${roots[key]}/dispatches/${dispatchId}/return`, { returned_at: hoursAgo(hours), result }, 200);
  const add = (key: string, hours: number) =>
    post(`${roots[key]}/dispatches`, { channel: "POSTAL", recipient_label: "Destinatario Sintetico Dois", sent_at: hoursAgo(hours) }, 201);

  // caso 1: fica DEVIDA, sem emissão e sem envio (a emissão pela rota sempre registra o envio nº 1).
  await issue("c2", true, "Observacao sintetica da emissao");
  await issue("edict", true);
  await issue("c3", true);
  await ret("c3", (await firstOf("c3")).id, "DELIVERED", 48);
  await issue("c4", true);
  await ret("c4", (await firstOf("c4")).id, "ABSENT", 48);
  await issue("c5", true);
  await ret("c5", (await firstOf("c5")).id, "DELIVERED", 60);
  const c5second = await add("c5", 40);
  await ret("c5", c5second.id, "ABSENT", 30);
  await post(`${roots.c5}/dispatches/${c5second.id}/void`, { reason: "Registro lancado na notificacao errada" }, 200);
  await issue("c6", true);
  const c6second = await add("c6", 40);
  await ret("c6", c6second.id, "REFUSED", 30);
  await issue("c7", true);
  await ret("c7", (await firstOf("c7")).id, "REFUSED", 30);
  await add("c7", 96); // enviado ANTES do nº 1 (72 h atrás): o "último envio" continua sendo o nº 1
  return ids;
}

test("T-U13 trilha pela rota (memória): delivery=awaiting_return e returned_undelivered, deliveryCounts, total paginado, soma com tipo/placa/situação e 400 invalid_delivery_filter", async () => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const headers = headersFor(tenantId, userId);
  const ids = await seedDeliveryCases(tenantId, userId, headers);
  const trail = async (query: string) => {
    const reply = await call("GET", `/impound-notifications?${query}`, headers);
    assert.equal(reply.status, 200, `${query}: ${reply.text}`);
    return reply.json as { items: Array<{ id: string; issueNote: string | null; delivery: any }>; total: number; deliveryCounts: unknown; counts: unknown };
  };
  const idsOf = (page: { items: Array<{ id: string }> }) => page.items.map((item) => item.id).sort();
  const set = (...keys: string[]) => keys.map((key) => ids[key]).sort();

  const awaiting = await trail("delivery=awaiting_return&pageSize=100");
  assert.deepEqual(idsOf(awaiting), set("c2", "edict", "c6", "c7"), "aguardando retorno");
  assert.equal(awaiting.total, 4);
  const undelivered = await trail("delivery=returned_undelivered&pageSize=100");
  assert.deepEqual(idsOf(undelivered), set("c4", "c6", "c7"), "devolvidas sem entrega (o caso 5, anulado, fica fora; o 7 conta pelo sent_at)");
  assert.equal(undelivered.total, 3);
  assert.deepEqual(awaiting.deliveryCounts, { awaitingReturn: 4, returnedUndelivered: 3 });

  // As contagens ignoram `status` e `delivery`; respeitam tipo e placa.
  const all = await trail("pageSize=100");
  assert.equal(all.total, 8);
  assert.deepEqual(all.deliveryCounts, { awaitingReturn: 4, returnedUndelivered: 3 });
  assert.deepEqual((await trail("status=DUE&delivery=awaiting_return")).deliveryCounts, { awaitingReturn: 4, returnedUndelivered: 3 });
  assert.equal((await trail("status=DUE&delivery=awaiting_return")).total, 0, "o filtro soma com a situação");
  const owners = await trail("kind=OWNER_INITIAL&delivery=awaiting_return&pageSize=100");
  assert.deepEqual(idsOf(owners), set("c2", "c6", "c7"));
  assert.deepEqual(owners.deliveryCounts, { awaitingReturn: 3, returnedUndelivered: 3 });
  const byPlate = await trail("plate=tua-0002&delivery=awaiting_return");
  assert.deepEqual(idsOf(byPlate), set("c2", "edict"));
  assert.deepEqual(byPlate.deliveryCounts, { awaitingReturn: 2, returnedUndelivered: 0 });
  assert.deepEqual(idsOf(await trail("plate=TUA0006&delivery=returned_undelivered")), set("c6"));
  assert.equal((await trail("plate=TUA0005&delivery=returned_undelivered")).total, 0);

  // O filtro vem ANTES da paginação: o total é o do filtro e as páginas não repetem nem perdem item.
  const page1 = await trail("delivery=awaiting_return&pageSize=3&page=1");
  const page2 = await trail("delivery=awaiting_return&pageSize=3&page=2");
  assert.equal(page1.total, 4);
  assert.equal(page2.total, 4);
  assert.deepEqual([page1.items.length, page2.items.length], [3, 1]);
  assert.deepEqual([...idsOf(page1), ...idsOf(page2)].sort(), set("c2", "edict", "c6", "c7"));

  // O resumo de cada item bate com o filtro, e a observação da emissão vem no item.
  for (const item of all.items) {
    assert.equal(item.delivery.openDispatches > 0, idsOf(awaiting).includes(item.id), `openDispatches de ${item.id}`);
    assert.equal(item.delivery.returnedUndelivered, idsOf(undelivered).includes(item.id), `returnedUndelivered de ${item.id}`);
  }
  assert.equal(all.items.find((item) => item.id === ids.c2)?.issueNote, "Observacao sintetica da emissao");
  assert.equal(all.items.find((item) => item.id === ids.c1)?.delivery.dispatchCount, 0, "caso 1: sem envio");
  assert.equal(all.items.find((item) => item.id === ids.c5)?.delivery.lastResult, "DELIVERED", "o envio anulado não é o último");
  assert.equal(all.items.find((item) => item.id === ids.c7)?.delivery.lastResult, "REFUSED", "o último é o de maior sent_at, não o de maior sequência");

  const invalid = await call("GET", "/impound-notifications?delivery=talvez", headers);
  assert.equal(`${invalid.status}:${invalid.reason}`, "400:invalid_delivery_filter");
});

// ── Carta: sentinelas de dado pessoal (E1.3) ────────────────────────────────────────────────────────────────
// Textos únicos semeados no cadastro. "Sentinelas = 0" = nenhuma delas em chave ou valor da resposta inteira.
const SENTINELS = {
  name: "Zelia Sentinela Nominal",
  street: "Rua Sentinela Logradouro",
  number: "4321",
  neighborhood: "Bairro Sentinela",
  city: "Cidade Sentinela",
  postalCode: "98765-432",
  email: "sentinela.carta@exemplo.test",
} as const;
const sentinelHits = (value: unknown, keys: readonly (keyof typeof SENTINELS)[] = Object.keys(SENTINELS) as (keyof typeof SENTINELS)[]) =>
  keys.filter((key) => JSON.stringify(value ?? null).includes(SENTINELS[key]));

// Pessoa com TODAS as sentinelas no cadastro (endereço completo e e-mail) e papel ativo no processo.
async function makeSentinelPerson(tenantId: string, processId: string, userId: string, role: "OWNER" | "BUYER" = "OWNER") {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: SENTINELS.name,
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [
      {
        kind: "ADDRESS",
        source: "test",
        street: SENTINELS.street,
        number: SENTINELS.number,
        neighborhood: SENTINELS.neighborhood,
        city: SENTINELS.city,
        state: "SP",
        postalCode: SENTINELS.postalCode,
      },
      { kind: "EMAIL", source: "test", email: SENTINELS.email },
    ],
    kinds: [],
    createdBy: userId,
    updatedBy: userId,
  });
  const created = await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: party.id,
    role,
    snapshot: { displayName: "x", documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
    source: "test",
  });
  return { roleId: created.id, partyId: party.id, contactId: party.contacts.find((c) => c.kind === "ADDRESS")!.id };
}

// Processo com notificação OWNER_INITIAL emitida pela rota à pessoa das sentinelas; devolve os ids e o envio nº 1.
async function seedLetterScene(tenantId: string, userId: string) {
  const admin = headersFor(tenantId, userId);
  const processId = await makeProcess(tenantId);
  const person = await makeSentinelPerson(tenantId, processId, userId);
  const notification = await dueNotification(tenantId, processId);
  const root = base(processId, notification.id);
  const issued = await call("POST", `${root}/issue`, admin, { channel: "POSTAL", recipient_role_id: person.roleId, issued_at: hoursAgo(72) });
  assert.equal(issued.status, 200, issued.text);
  const [dispatch] = itemsOf(await call("GET", `${root}/dispatches`, admin));
  assert.ok(dispatch?.id);
  return { admin, processId, notificationId: notification.id, root, person, dispatchId: dispatch.id as string };
}

const accessLogs = (tenantId: string) => getMemoryPartyRepositoryForTests().accesses.filter((row) => row.tenantId === tenantId);

test("T-R3b carta completa (impound:notify + parties:read_personal): nome e endereço semeados, sem e-mail, uma linha de acesso por chamada gravada antes da entrega; registro que falha → 503 sem dado", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const scene = await seedLetterScene(tenantId, userId);
  for (const permission of ["impound:notify", "parties:read_personal"] as const)
    assert.ok(ROLE_PERMISSIONS.legacy_yard_supervisor.includes(permission), `o papel real do catálogo tem ${permission}`);
  const actors = [
    { name: "papel legacy_yard_supervisor do catálogo", userId: randomUUID(), options: { role: "legacy_yard_supervisor" } },
    { name: "sintético com as duas chaves", userId: randomUUID(), options: { permissions: ["impound:notify", "parties:read_personal"] } },
  ];
  for (const who of actors) {
    const headers = headersFor(tenantId, who.userId, who.options);
    for (const body of [{ dispatch_id: scene.dispatchId }, { recipient_role_id: scene.person.roleId }]) {
      const before = accessLogs(tenantId).length;
      const reply = await call("POST", `${scene.root}/letter`, headers, body);
      assert.equal(reply.status, 200, `${who.name}: ${reply.text}`);
      const data = reply.json.data;
      assert.equal(data.restricted, false);
      assert.equal(data.restrictedReason, undefined);
      assert.equal(data.recipient.name, SENTINELS.name);
      assert.deepEqual(
        {
          street: data.recipient.address.street,
          number: data.recipient.address.number,
          neighborhood: data.recipient.address.neighborhood,
          city: data.recipient.address.city,
          postalCode: data.recipient.address.postalCode,
        },
        { street: SENTINELS.street, number: SENTINELS.number, neighborhood: SENTINELS.neighborhood, city: SENTINELS.city, postalCode: SENTINELS.postalCode },
        "o endereço é o semeado",
      );
      assert.deepEqual(sentinelHits(reply.json, ["email"]), [], "a carta não traz e-mail");
      assert.equal(reply.text.includes(scene.person.partyId), false, "sem id de pessoa");
      assert.equal(reply.text.includes(scene.person.contactId), false, "sem id de contato");
      assert.equal(reply.text.includes(tenantId), false, "sem tenant_id");
      // Uma linha de acesso por chamada, com a classe e o propósito vigentes (E4.21 Q1) e o ator certo, sem valor pessoal.
      const logs = accessLogs(tenantId).slice(before);
      assert.equal(logs.length, 1, `${who.name}: uma linha de acesso por chamada`);
      assert.deepEqual(
        { partyId: logs[0]!.partyId, actorId: logs[0]!.actorId, fieldClass: logs[0]!.fieldClass, purpose: logs[0]!.purpose },
        { partyId: scene.person.partyId, actorId: who.userId, fieldClass: "NOTIFICATION_LETTER_PERSONAL", purpose: "print_notification_letter" },
      );
      assert.deepEqual(sentinelHits(logs), [], "o registro de acesso não guarda valor pessoal");
    }
  }

  // Ordem: a gravação vem ANTES da entrega. O registro do acesso é embrulhado por um contador que só repassa;
  // quando a resposta chega, a linha já existe; e, se a gravação lança, nada é entregue (503, sentinelas = 0).
  const parties = getMemoryPartyRepositoryForTests();
  const original = parties.logAccess.bind(parties);
  const order: string[] = [];
  parties.logAccess = async (input) => {
    const row = await original(input);
    order.push("gravou");
    return row;
  };
  try {
    const headers = headersFor(tenantId, actors[1]!.userId, actors[1]!.options);
    const reply = await call("POST", `${scene.root}/letter`, headers, { dispatch_id: scene.dispatchId });
    order.push("entregou");
    assert.equal(reply.status, 200);
    assert.deepEqual(order, ["gravou", "entregou"]);
    parties.logAccess = async () => {
      throw new Error("registro de acesso indisponível");
    };
    const before = accessLogs(tenantId).length;
    for (const body of [{ dispatch_id: scene.dispatchId }, { recipient_role_id: scene.person.roleId }]) {
      const failed = await call("POST", `${scene.root}/letter`, headers, body);
      assert.equal(failed.status, 503, failed.text);
      assert.deepEqual(sentinelHits(failed.json), [], "503 sem nenhuma sentinela");
      assert.deepEqual(sentinelHits(failed.text), []);
    }
    assert.equal(accessLogs(tenantId).length, before);
  } finally {
    parties.logAccess = original;
  }
});
