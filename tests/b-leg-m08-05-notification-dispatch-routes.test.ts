// B-LEG-M08-05 (Emenda 4, E4.6) — os envios de notificação PELA ROTA, em memória. O par no banco vive em
// `tests/b-leg-m08-05-notification-dispatch-db.test.ts`. Cada caso começa pelo identificador do plano.
// Sem sleep, retry nem skip. Todo dado pessoal é sintético.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { ROLE_PERMISSIONS, TENANT_ASSIGNABLE_ROLES, getRolePermissions } from "../src/modules/core-saas/permissions/catalog.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { NotificationRecipientAdapter } from "../src/modules/parties/notification-recipient.adapter.js";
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
// A resposta e o registro de acesso trazem UUIDs sorteados: uma sentinela só com [0-9a-f-] (o número era "4321")
// aparece neles por acaso e acusa vazamento que não houve. Por isso cada uma leva ao menos um caractere que UUID
// não tem, e o teste logo abaixo trava isso.
const SENTINELS = {
  name: "Zelia Sentinela Nominal",
  street: "Rua Sentinela Logradouro",
  number: "Lote 4321",
  neighborhood: "Bairro Sentinela",
  city: "Cidade Sentinela",
  postalCode: "CEP 98765-432",
  email: "sentinela.carta@exemplo.test",
} as const;
const sentinelHits = (value: unknown, keys: readonly (keyof typeof SENTINELS)[] = Object.keys(SENTINELS) as (keyof typeof SENTINELS)[]) =>
  keys.filter((key) => JSON.stringify(value ?? null).includes(SENTINELS[key]));

test("sentinelas da carta: nenhuma cabe num UUID, e a varredura não acusa um UUID que traz os mesmos dígitos", () => {
  for (const [key, value] of Object.entries(SENTINELS)) assert.match(value, /[^0-9a-f-]/i, `${key}: ${value} caberia num UUID`);
  assert.deepEqual(sentinelHits({ id: "43214321-4321-4321-8432-143214321432" }), []);
});

// Pessoa com TODAS as sentinelas no cadastro (endereço completo e e-mail) e papel ativo no processo.
async function makeSentinelPerson(
  tenantId: string,
  processId: string,
  userId: string,
  role: "OWNER" | "BUYER" = "OWNER",
  identity: { name: string; street: string } = SENTINELS,
) {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: identity.name,
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [
      {
        kind: "ADDRESS",
        source: "test",
        street: identity.street,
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
async function seedLetterScene(tenantId: string, userId: string, options: { identity?: { name: string; street: string }; arNumber?: string } = {}) {
  const admin = headersFor(tenantId, userId);
  const processId = await makeProcess(tenantId);
  const person = await makeSentinelPerson(tenantId, processId, userId, "OWNER", options.identity);
  const notification = await dueNotification(tenantId, processId);
  const root = base(processId, notification.id);
  const issued = await call("POST", `${root}/issue`, admin, {
    channel: "POSTAL",
    recipient_role_id: person.roleId,
    issued_at: hoursAgo(72),
    ...(options.arNumber ? { ar_number: options.arNumber } : {}),
  });
  assert.equal(issued.status, 200, issued.text);
  const [dispatch] = itemsOf(await call("GET", `${root}/dispatches`, admin));
  assert.ok(dispatch?.id);
  return { admin, processId, notificationId: notification.id, root, person, dispatchId: dispatch.id as string };
}

test("F24: a carta usa o selo escolhido e retorna 409 se houver mais de um sem papel definido", async (t) => {
  reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const scene = await seedLetterScene(tenantId, userId);
  const { getMemoryLetterCadastrosRepositoryForTests } = await import("../src/modules/letter-cadastros/letter-cadastros.service.js");
  const { getMemoryAttachmentRepositoryForTests } = await import("../src/modules/attachments/attachment.service.js");
  const repository = getMemoryLetterCadastrosRepositoryForTests();
  const { env } = await import("../src/config/env.js");
  const previousStorage = env.CHECKLIST_STORAGE_LOCAL_DIR;
  const storageDir = join(tmpdir(), "f24-carta-anexos");
  env.CHECKLIST_STORAGE_LOCAL_DIR = storageDir;
  t.after(() => { env.CHECKLIST_STORAGE_LOCAL_DIR = previousStorage; });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYxoAAAAASUVORK5CYII=", "base64");
  const branchId = randomUUID();
  const authorityUnitId = randomUUID();
  repository.registerIssuerContextForTests(tenantId, scene.processId, { branchId, authorityUnitId });
  async function addSeal(roleTitle: string) {
    const seal = await repository.createSeal({
      tenantId, branchId, authorityUnitId, roleTitle, attachmentId: null, status: "ACTIVE",
      authorizedFrom: new Date(0), authorizedUntil: null, actorUserId: userId,
    });
    const storageKey = `${tenantId}/official_authority_seal/${seal.id}/selo.png`;
    const imagePath = join(storageDir, storageKey);
    await mkdir(dirname(imagePath), { recursive: true });
    await writeFile(imagePath, png, { flag: "wx" });
    t.diagnostic(`Fixture de selo: ${imagePath}`);
    const attachment = await getMemoryAttachmentRepositoryForTests().createAttachment({
      tenantId, entityType: "official_authority_seal", entityId: seal.id, contentType: "image/png",
      fileName: "selo.png", status: "stored", fileUrl: "selo.png", extension: "png",
      sizeBytes: png.length, storageProvider: "local", storageKey, uploadedBy: userId, createdBy: userId,
    });
    assert.ok(attachment);
    await repository.updateSeal(tenantId, seal.id, { attachmentId: attachment.id, actorUserId: userId });
    return { attachmentId: attachment.id, roleTitle };
  }
  const body = { dispatch_id: scene.dispatchId };
  const issue = (payload = body) => call("POST", `${scene.root}/letter`, scene.admin, payload);
  const first = await addSeal("Direção");
  const automatic = await issue();
  assert.equal(automatic.status, 200, automatic.text);
  assert.deepEqual(automatic.json.data.marks.authoritySeal, first);
  const second = await addSeal("Fiscalização");
  const ambiguous = await issue();
  assert.equal(ambiguous.status, 409, ambiguous.text);
  assert.match(ambiguous.text, /escolha o selo/i);
  const chosen = await issue({ ...body, seal_role_title: second.roleTitle } as typeof body);
  assert.equal(chosen.status, 200, chosen.text);
  assert.deepEqual(chosen.json.data.marks.authoritySeal, second);

  // Usa a própria porta da carta, que autoriza o processo do envio e revê a seleção antes de servir o binário.
  const query = new URLSearchParams({ seal_attachment_id: second.attachmentId, seal_role_title: second.roleTitle });
  const address = server.address() as AddressInfo;
  const image = await fetch(`http://127.0.0.1:${address.port}/api/v1${scene.root}/letter?${query}`, {
    method: "POST", headers: headersFor(tenantId, randomUUID(), { permissions: ["impound:notify"] }),
  });
  assert.equal(image.status, 200);
  assert.match(image.headers.get("content-type") ?? "", /image\/png/);
  assert.match(image.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  query.set("seal_attachment_id", first.attachmentId);
  const wrong = await call("POST", `${scene.root}/letter?${query}`, scene.admin);
  assert.equal(wrong.status, 404);
  assert.equal(wrong.reason, "seal_attachment_not_found");
});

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

// ── E4.11 passo 5 — matriz de permissão, isolamento entre organizações, carta restrita e trilha mascarada ──
// Contador que só repassa: quantas vezes a leitura do dado completo da carta (adaptador REAL) foi chamada.
async function countingLetterLoads<T>(fn: (loads: () => number) => Promise<T>): Promise<T> {
  const original = NotificationRecipientAdapter.prototype.loadLetterRecipient;
  let loads = 0;
  NotificationRecipientAdapter.prototype.loadLetterRecipient = function (this: NotificationRecipientAdapter, ...args) {
    loads += 1;
    return original.apply(this, args);
  };
  try {
    return await fn(() => loads);
  } finally {
    NotificationRecipientAdapter.prototype.loadLetterRecipient = original;
  }
}
const MASKED_LABEL = "Proprietário · Z. S. N.";

test("T-R1 matriz de permissão das 5 rotas novas por papel real do catálogo (gerada de ROLE_PERMISSIONS): 403 onde falta a chave, e só onde falta", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const scene = await seedLetterScene(tenantId, randomUUID());
  const ghost = randomUUID();
  const routes: Array<{ name: string; method: string; path: string; body?: unknown; permission: "impound:read" | "impound:notify" }> = [
    { name: "GET dispatches", method: "GET", path: `${scene.root}/dispatches`, permission: "impound:read" },
    { name: "POST dispatches", method: "POST", path: `${scene.root}/dispatches`, body: {}, permission: "impound:notify" },
    { name: "POST return", method: "POST", path: `${scene.root}/dispatches/${ghost}/return`, body: {}, permission: "impound:notify" },
    { name: "POST void", method: "POST", path: `${scene.root}/dispatches/${ghost}/void`, body: {}, permission: "impound:notify" },
    { name: "POST letter", method: "POST", path: `${scene.root}/letter`, body: {}, permission: "impound:notify" },
  ];
  const roles = [...TENANT_ASSIGNABLE_ROLES];
  assert.ok(roles.length >= 5, "a lista de papéis vem do catálogo e não está vazia");
  const sides = new Map<string, { allowed: string[]; denied: string[] }>();
  for (const route of routes) sides.set(route.name, { allowed: [], denied: [] });
  for (const role of roles) {
    const permissions = getRolePermissions(role);
    for (const route of routes) {
      const reply = await call(route.method, route.path, headersFor(tenantId, randomUUID(), { role }), route.body);
      const has = permissions.includes(route.permission);
      if (has) {
        assert.notEqual(reply.status, 403, `${role} tem ${route.permission}: ${route.name} não pode ser 403`);
        assert.notEqual(reply.status, 401, `${role}: ${route.name}`);
        sides.get(route.name)!.allowed.push(role);
      } else {
        assert.equal(reply.status, 403, `${role} não tem ${route.permission}: ${route.name} → 403 (veio ${reply.status})`);
        assert.deepEqual(sentinelHits(reply.text), [], `${role}: 403 sem dado`);
        sides.get(route.name)!.denied.push(role);
      }
    }
  }
  for (const [name, side] of sides) {
    assert.ok(side.allowed.length > 0, `${name}: algum papel do catálogo passa`);
    assert.ok(side.denied.length > 0, `${name}: algum papel do catálogo é barrado`);
  }
  // A matriz só morde a troca de chave se existir papel que lê e não notifica (e ele tem de ser barrado nas 4 rotas de escrita).
  const readOnly = roles.filter((role) => getRolePermissions(role).includes("impound:read") && !getRolePermissions(role).includes("impound:notify"));
  assert.ok(readOnly.length > 0, "há papel com impound:read e sem impound:notify");
  for (const name of ["POST dispatches", "POST return", "POST void", "POST letter"])
    for (const role of readOnly) assert.ok(sides.get(name)!.denied.includes(role), `${role} lê e não notifica: barrado em ${name}`);
  assert.equal(accessLogs(tenantId).length, 0, "nenhuma chamada da matriz abriu dado pessoal de fato (corpo vazio)");
});

test("T-R2 três organizações: ids de B e C usados por A → 404 em todas as rotas (inclusive a carta, nos dois modos); listas e contagens de A não trazem nada de B e C", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const orgs = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
  const users = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
  const identities = {
    a: { name: "Pessoa Da Organizacao A", street: "Rua Da Organizacao A" },
    b: { name: "Fulana Marcador Beta", street: "Rua Marcador Beta" },
    c: { name: "Sicrano Marcador Gama", street: "Rua Marcador Gama" },
  };
  const a = await seedLetterScene(orgs.a, users.a, { identity: identities.a });
  const b = await seedLetterScene(orgs.b, users.b, { identity: identities.b });
  const c = await seedLetterScene(orgs.c, users.c, { identity: identities.c });
  const foreignMarks = ["Marcador Beta", "Marcador Gama"];
  const clean = (reply: Reply, where: string) => {
    for (const mark of foreignMarks) assert.equal(reply.text.includes(mark), false, `${where}: sem "${mark}"`);
    for (const foreign of [b, c])
      for (const id of [foreign.person.partyId, foreign.person.contactId, foreign.dispatchId, foreign.notificationId])
        assert.equal(reply.text.includes(id), false, `${where}: sem id de outra organização`);
  };
  const modes = [
    { name: "com as duas chaves", headers: headersFor(orgs.a, users.a, { permissions: ["impound:read", "impound:notify", "parties:read_personal"] }) },
    { name: "só impound:notify", headers: headersFor(orgs.a, users.a, { permissions: ["impound:read", "impound:notify"] }) },
  ];
  const logsBefore = { a: accessLogs(orgs.a).length, b: accessLogs(orgs.b).length, c: accessLogs(orgs.c).length };

  await countingLetterLoads(async (loads) => {
    for (const foreign of [b, c]) {
      for (const mode of modes) {
        const attempts: Array<{ name: string; method: string; path: string; body?: unknown }> = [
          // Caminho inteiro da outra organização.
          { name: "GET dispatches", method: "GET", path: `${foreign.root}/dispatches` },
          { name: "POST dispatches", method: "POST", path: `${foreign.root}/dispatches`, body: { channel: "POSTAL", recipient_label: "Destinatario Sintetico" } },
          { name: "POST return", method: "POST", path: `${foreign.root}/dispatches/${foreign.dispatchId}/return`, body: { returned_at: hoursAgo(1), result: "DELIVERED" } },
          { name: "POST void", method: "POST", path: `${foreign.root}/dispatches/${foreign.dispatchId}/void`, body: { reason: "Tentativa de outra organizacao" } },
          { name: "POST letter (dispatch_id)", method: "POST", path: `${foreign.root}/letter`, body: { dispatch_id: foreign.dispatchId } },
          { name: "POST letter (recipient_role_id)", method: "POST", path: `${foreign.root}/letter`, body: { recipient_role_id: foreign.person.roleId } },
          { name: "POST issue", method: "POST", path: `${foreign.root}/issue`, body: { channel: "POSTAL" } },
          // Processo e notificação de A, com ids de B/C no meio.
          { name: "A + notificação alheia", method: "GET", path: `${base(a.processId, foreign.notificationId)}/dispatches` },
          { name: "A + envio alheio (return)", method: "POST", path: `${a.root}/dispatches/${foreign.dispatchId}/return`, body: { returned_at: hoursAgo(1), result: "DELIVERED" } },
          { name: "A + envio alheio (void)", method: "POST", path: `${a.root}/dispatches/${foreign.dispatchId}/void`, body: { reason: "Tentativa de outra organizacao" } },
          { name: "A + envio alheio (carta)", method: "POST", path: `${a.root}/letter`, body: { dispatch_id: foreign.dispatchId } },
          { name: "A + papel alheio (carta)", method: "POST", path: `${a.root}/letter`, body: { recipient_role_id: foreign.person.roleId } },
          { name: "A + papel e contato alheios (carta)", method: "POST", path: `${a.root}/letter`, body: { recipient_role_id: foreign.person.roleId, recipient_contact_id: foreign.person.contactId } },
          { name: "A + papel alheio (novo envio)", method: "POST", path: `${a.root}/dispatches`, body: { channel: "POSTAL", recipient_role_id: foreign.person.roleId } },
        ];
        for (const attempt of attempts) {
          const reply = await call(attempt.method, attempt.path, mode.headers, attempt.body);
          assert.equal(reply.status, 404, `${attempt.name} (${mode.name}): 404, nunca 200 restrito (veio ${reply.status} ${reply.text})`);
          clean(reply, `${attempt.name} (${mode.name})`);
        }
      }
    }
    assert.equal(loads(), 0, "a leitura do dado completo não foi chamada nenhuma vez");
  });
  assert.deepEqual({ a: accessLogs(orgs.a).length, b: accessLogs(orgs.b).length, c: accessLogs(orgs.c).length }, logsBefore, "0 linha de acesso nova em A, B e C");

  // Papel de A com o contato de outra organização: o novo envio recusa (422), e a prévia da carta nunca traz o
  // endereço alheio (a página 1 é da pessoa de A, com o endereço dela; nada de B ou C é aberto nem registrado).
  for (const foreign of [b, c]) {
    const body = { recipient_role_id: a.person.roleId, recipient_contact_id: foreign.person.contactId };
    const refused = await call("POST", `${a.root}/dispatches`, modes[0]!.headers, { channel: "POSTAL", ...body });
    assert.equal(refused.status, 422, refused.text);
    assert.equal(refused.reason, "recipient_contact_mismatch");
    for (const mode of modes) {
      const preview = await call("POST", `${a.root}/letter`, mode.headers, body);
      clean(preview, `prévia com papel de A e contato alheio (${mode.name})`);
      if (preview.status === 200)
        assert.ok(
          preview.json.data.recipient.address === null || preview.json.data.recipient.address.street === identities.a.street,
          "a prévia só pode trazer o endereço da própria pessoa de A (ou nenhum), nunca o do contato alheio",
        );
      else assert.ok(preview.status === 404 || preview.status === 422, `prévia (${mode.name}): ${preview.status}`);
    }
  }
  assert.deepEqual({ b: accessLogs(orgs.b).length, c: accessLogs(orgs.c).length }, { b: logsBefore.b, c: logsBefore.c }, "nenhuma pessoa de B ou C foi aberta");

  // Nada mudou em B e C.
  for (const [key, foreign] of [["b", b], ["c", c]] as const) {
    const own = itemsOf(await call("GET", `${foreign.root}/dispatches`, headersFor(orgs[key], users[key])));
    assert.equal(own.length, 1);
    assert.deepEqual({ returnedAt: own[0].returnedAt, voidedAt: own[0].voidedAt }, { returnedAt: null, voidedAt: null }, `o envio de ${key} segue intacto`);
  }

  // Listas e contagens de A só com o que é de A (itens, delivery e deliveryCounts).
  const trail = await call("GET", "/impound-notifications?pageSize=100", a.admin);
  assert.equal(trail.status, 200);
  assert.deepEqual(trail.json.items.map((item: any) => item.id), [a.notificationId]);
  assert.equal(trail.json.total, 1);
  assert.deepEqual(trail.json.deliveryCounts, { awaitingReturn: 1, returnedUndelivered: 0 });
  assert.equal(trail.json.items[0].delivery.dispatchCount, 1);
  clean(trail, "trilha de A");
  const awaiting = await call("GET", "/impound-notifications?delivery=awaiting_return&pageSize=100", a.admin);
  assert.deepEqual(awaiting.json.items.map((item: any) => item.id), [a.notificationId]);
  const byProcess = await call("GET", `/impound-processes/${a.processId}/notifications`, a.admin);
  assert.equal(byProcess.status, 200);
  assert.deepEqual(itemsOf(byProcess).map((item: any) => item.id), [a.notificationId]);
  clean(byProcess, "notificações do processo de A");
  const foreignProcess = await call("GET", `/impound-processes/${b.processId}/notifications`, a.admin);
  assert.ok(foreignProcess.status === 404 || itemsOf(foreignProcess).length === 0, "processo de B visto por A: 404 ou lista vazia");
  clean(foreignProcess, "notificações do processo de B vistas por A");

  // O repositório de envios em memória filtra pela organização na própria busca (não depende do serviço acima dele).
  const repository = (createMemoryNotificationService().dispatchService as any).dispatches;
  assert.equal((await repository.find(orgs.b, b.processId, b.notificationId, b.dispatchId))?.id, b.dispatchId, "controle: B acha o próprio envio");
  assert.equal(await repository.find(orgs.a, b.processId, b.notificationId, b.dispatchId), undefined, "A não acha o envio de B pelo repositório");
});

test("T-R3 carta restrita (impound:notify sem parties:read_personal): só impound:notify e impound:notify + parties:read → 200 restrito, sem nome nem endereço, leitura completa não chamada, 0 linha de acesso", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const scene = await seedLetterScene(tenantId, randomUUID());
  assert.ok(ROLE_PERMISSIONS.manager.includes("impound:notify"), "o manager do catálogo tem impound:notify");
  assert.equal((ROLE_PERMISSIONS.manager as readonly string[]).includes("parties:read_personal"), true, "B-LEG-M08-05P: o Gestor tem parties:read_personal; a carta dele é a completa (T-C9)");
  const actors = [
    { name: "sintético só com impound:notify", options: { permissions: ["impound:notify"] } },
    { name: "sintético com impound:notify + parties:read", options: { permissions: ["impound:notify", "parties:read"] } },
  ];
  await countingLetterLoads(async (loads) => {
    for (const who of actors) {
      const headers = headersFor(tenantId, randomUUID(), who.options);
      for (const body of [{ dispatch_id: scene.dispatchId }, { recipient_role_id: scene.person.roleId }]) {
        const reply = await call("POST", `${scene.root}/letter`, headers, body);
        assert.equal(reply.status, 200, `${who.name}: ${reply.text}`);
        const data = reply.json.data;
        assert.equal(data.restricted, true, who.name);
        assert.equal(data.restrictedReason, "personal_data_permission_required");
        assert.equal(data.recipient.name, null);
        assert.equal(data.recipient.address, null);
        assert.equal(data.recipient.label, MASKED_LABEL, "o rótulo é o mascarado");
        assert.equal(data.recipient.hasAddress, true);
        assert.deepEqual(sentinelHits(reply.json), [], `${who.name}: sentinelas = 0`);
        assert.equal(reply.text.includes(scene.person.partyId), false);
      }
    }
    assert.equal(loads(), 0, "loadLetterRecipient foi chamada 0 vezes");
  });
  assert.equal(accessLogs(tenantId).length, 0, "0 linha de acesso: nada foi aberto");
});

test("T-R3c matriz gerada do catálogo: para cada papel com impound:notify, a carta sai completa se e só se o papel tem parties:read_personal", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const scene = await seedLetterScene(tenantId, randomUUID());
  const notifiers = TENANT_ASSIGNABLE_ROLES.filter((role) => getRolePermissions(role).includes("impound:notify"));
  assert.ok(notifiers.length > 0, "a lista gerada não pode vir vazia");
  for (const role of notifiers) {
    const personal = getRolePermissions(role).includes("parties:read_personal");
    for (const body of [{ dispatch_id: scene.dispatchId }, { recipient_role_id: scene.person.roleId }]) {
      const before = accessLogs(tenantId).length;
      const reply = await call("POST", `${scene.root}/letter`, headersFor(tenantId, randomUUID(), { role }), body);
      assert.equal(reply.status, 200, `${role}: ${reply.text}`);
      assert.equal(reply.json.data.restricted, !personal, `${role}: completa se e só se tem parties:read_personal`);
      if (personal) {
        assert.equal(reply.json.data.recipient.name, SENTINELS.name, role);
        assert.equal(reply.json.data.recipient.address.street, SENTINELS.street, role);
        assert.equal(accessLogs(tenantId).length, before + 1, `${role}: uma linha de acesso`);
      } else {
        assert.deepEqual(sentinelHits(reply.json), [], `${role}: sentinelas = 0`);
        assert.equal(reply.json.data.recipient.name, null, role);
        assert.equal(reply.json.data.recipient.address, null, role);
        assert.equal(accessLogs(tenantId).length, before, `${role}: nenhuma linha de acesso`);
      }
    }
  }
});

test("T-R3d carta com parties:read_personal e sem impound:notify → 403, sentinelas = 0 e 0 linha de acesso", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const scene = await seedLetterScene(tenantId, randomUUID());
  await countingLetterLoads(async (loads) => {
    for (const permissions of [["parties:read_personal"], ["impound:read", "parties:read", "parties:read_personal"]]) {
      for (const body of [{ dispatch_id: scene.dispatchId }, { recipient_role_id: scene.person.roleId }]) {
        const reply = await call("POST", `${scene.root}/letter`, headersFor(tenantId, randomUUID(), { permissions }), body);
        assert.equal(reply.status, 403, reply.text);
        assert.deepEqual(sentinelHits(reply.text), []);
      }
    }
    assert.equal(loads(), 0);
  });
  assert.equal(accessLogs(tenantId).length, 0);
});

const AR_FULL = "AR123456789BR";
const AR_MASKED = "*********89BR";

test("T-R4 trilha de envios: destinatário mascarado com e sem parties:read_personal; número do AR inteiro só com impound:notify", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const scene = await seedLetterScene(tenantId, randomUUID(), { arNumber: AR_FULL });
  const read = async (permissions: readonly string[]) => {
    const reply = await call("GET", `${scene.root}/dispatches`, headersFor(tenantId, randomUUID(), { permissions }));
    assert.equal(reply.status, 200, reply.text);
    const [item] = itemsOf(reply);
    assert.deepEqual(
      { role: item.recipient.role, roleLabel: item.recipient.roleLabel, label: item.recipient.label, hasAddress: item.recipient.hasAddress, addressIsCurrent: item.recipient.addressIsCurrent },
      { role: "OWNER", roleLabel: "Proprietário", label: MASKED_LABEL, hasAddress: true, addressIsCurrent: true },
      `destinatário mascarado (${permissions.join(",")})`,
    );
    assert.deepEqual(sentinelHits(reply.json), [], `sentinelas = 0 (${permissions.join(",")})`);
    return item.arNumber as string;
  };
  assert.equal(await read(["impound:read", "impound:notify"]), AR_FULL, "com impound:notify o AR vem inteiro");
  assert.equal(await read(["impound:read", "impound:notify", "parties:read_personal"]), AR_FULL);
  assert.equal(await read(["impound:read"]), AR_MASKED, "sem impound:notify, só os 4 últimos caracteres");
  assert.equal(await read(["impound:read", "parties:read_personal"]), AR_MASKED, "parties:read_personal não abre o AR nem o destinatário");
  assert.equal(accessLogs(tenantId).length, 0, "a trilha nunca abre dado pessoal");
});

test("T-R4b trilha sem endereço para impound:read: envios, notificações do processo e trilha da organização só com rótulo mascarado e AR com os 4 últimos; com parties:read_personal o resultado é o mesmo", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const scene = await seedLetterScene(tenantId, randomUUID(), { arNumber: AR_FULL });
  const userId = randomUUID();
  const paths = [`${scene.root}/dispatches`, `/impound-processes/${scene.processId}/notifications`, "/impound-notifications?pageSize=100"];
  const snapshotOf = async (permissions: readonly string[]) => {
    const replies: string[] = [];
    for (const path of paths) {
      const reply = await call("GET", path, headersFor(tenantId, userId, { permissions }));
      assert.equal(reply.status, 200, `${path}: ${reply.text}`);
      assert.deepEqual(sentinelHits(reply.json), [], `${path} (${permissions.join(",")}): sentinelas = 0`);
      assert.equal(reply.text.includes(AR_FULL), false, `${path}: o AR inteiro não sai`);
      for (const id of [scene.person.partyId, scene.person.contactId, tenantId]) assert.equal(reply.text.includes(id), false, `${path}: sem id de pessoa, contato ou organização`);
      replies.push(reply.text);
    }
    return replies;
  };
  const plain = await snapshotOf(["impound:read"]);
  const [dispatch] = JSON.parse(plain[0]!).items ?? JSON.parse(plain[0]!).data?.items ?? JSON.parse(plain[0]!).data;
  assert.equal(dispatch.recipient.label, MASKED_LABEL);
  assert.equal(dispatch.arNumber, AR_MASKED);
  // Nas duas listas de notificações, o destinatário (recipientRef) ou não vem ou é o rótulo mascarado; nunca outro texto.
  const refs = [...(JSON.parse(plain[1]!).items ?? JSON.parse(plain[1]!).data?.items ?? []), ...JSON.parse(plain[2]!).items].map((item: any) => item.recipientRef);
  assert.equal(refs.length, 2);
  for (const ref of refs) assert.ok(ref === null || ref === MASKED_LABEL, `recipientRef só nulo ou mascarado (veio ${ref})`);
  const personal = await snapshotOf(["impound:read", "parties:read_personal"]);
  assert.deepEqual(personal, plain, "com parties:read_personal a trilha é a mesma: ela nunca abre o dado");
  assert.equal(accessLogs(tenantId).length, 0);
});

test("T-R5 nenhuma resposta das 8 rotas de notificação, nem de GET /impound-presentations, traz tenant_id, recipient_party_id ou recipient_contact_id (varredura recursiva de chaves e valores)", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const scene = await seedLetterScene(tenantId, userId, { arNumber: AR_FULL });
  const headers = headersFor(tenantId, userId, { permissions: undefined });
  const buyer = await makeSentinelPerson(tenantId, scene.processId, userId, "BUYER", { name: "Comprador Sintetico Varredura", street: "Rua Do Comprador Varredura" });
  // Uma 2ª notificação DEVIDA no mesmo processo (edital), para exercitar a emissão dentro da varredura.
  const second = await dueNotification(tenantId, scene.processId, "COMPLEMENTARY_EDICT");
  const forbiddenKey = /^(tenant_?id|recipient_?party_?id|recipient_?contact_?id|party_?id|contact_?id)$/i;
  const forbiddenValues = [tenantId, scene.person.partyId, scene.person.contactId, buyer.partyId, buyer.contactId];
  const scan = (value: unknown, where: string, trail = "$"): void => {
    if (Array.isArray(value)) return value.forEach((item, index) => scan(item, where, `${trail}[${index}]`));
    if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        assert.equal(forbiddenKey.test(key), false, `${where}: chave proibida ${trail}.${key}`);
        scan(inner, where, `${trail}.${key}`);
      }
      return;
    }
    if (typeof value === "string") for (const forbidden of forbiddenValues) assert.equal(value.includes(forbidden), false, `${where}: valor proibido em ${trail}`);
  };
  const seen: string[] = [];
  const check = async (name: string, method: string, path: string, body: unknown, expected: number, as: Headers = headers) => {
    const reply = await call(method, path, as, body);
    assert.equal(reply.status, expected, `${name}: ${reply.text}`);
    assert.ok(reply.json && typeof reply.json === "object", `${name}: corpo JSON`);
    scan(reply.json, name);
    seen.push(name);
    return reply;
  };
  await check("GET notificações do processo", "GET", `/impound-processes/${scene.processId}/notifications`, undefined, 200);
  await check("GET trilha da organização", "GET", "/impound-notifications?pageSize=100", undefined, 200);
  await check("POST issue", "POST", `${base(scene.processId, second.id)}/issue`, { channel: "POSTAL", recipient_role_id: buyer.roleId, recipient_contact_id: buyer.contactId }, 200);
  await check("GET dispatches", "GET", `${scene.root}/dispatches`, undefined, 200);
  const created = await check("POST dispatches", "POST", `${scene.root}/dispatches`, { channel: "POSTAL", recipient_role_id: buyer.roleId, recipient_contact_id: buyer.contactId, ar_number: "AR987654321BR" }, 201);
  const createdId = (created.json.data?.id ?? created.json.id) as string;
  await check("POST return", "POST", `${scene.root}/dispatches/${scene.dispatchId}/return`, { returned_at: hoursAgo(1), result: "ABSENT" }, 200);
  await check("POST void", "POST", `${scene.root}/dispatches/${createdId}/void`, { reason: "Registro lancado na notificacao errada" }, 200);
  await check("POST letter (completa)", "POST", `${scene.root}/letter`, { dispatch_id: scene.dispatchId }, 200);
  await check("POST letter (prévia)", "POST", `${scene.root}/letter`, { recipient_role_id: scene.person.roleId }, 200);
  // B-LEG-M05-08a: a leitura passou a exigir presentation:read, que nasce bloqueada para tenant_admin (gerente lê).
  await check("GET /impound-presentations", "GET", "/impound-presentations", undefined, 200, headersFor(tenantId, userId, { role: "manager" }));
  await check("GET /impound-notifications/to-notify", "GET", "/impound-notifications/to-notify", undefined, 200);
  assert.equal(seen.length, 11);
  // Os erros também não vazam.
  for (const [name, method, path, body] of [
    ["404 do envio", "POST", `${scene.root}/dispatches/${randomUUID()}/return`, { returned_at: hoursAgo(1), result: "ABSENT" }],
    ["409 do envio anulado", "POST", `${scene.root}/dispatches/${createdId}/void`, { reason: "De novo" }],
    ["400 da trilha", "GET", "/impound-notifications?delivery=talvez", undefined],
  ] as const) {
    const reply = await call(method, path, headers, body);
    assert.ok(reply.status >= 400 && reply.status < 500, `${name}: ${reply.status}`);
    scan(reply.json, name);
  }
});

test("T-R6 client_action_id repetido → 200 com o mesmo envio, sem linha nova; a mesma chave em outra notificação → 409 client_action_conflict", async () => {
  reset();
  getMemoryPartyRepositoryForTests().reset();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const scene = await seedLetterScene(tenantId, userId);
  const clientActionId = randomUUID();
  const body = { channel: "POSTAL", recipient_label: "Destinatario Sintetico Repetido", ar_number: AR_FULL, client_action_id: clientActionId };
  const first = await call("POST", `${scene.root}/dispatches`, scene.admin, body);
  assert.equal(first.status, 201, first.text);
  const firstId = first.json.data?.id ?? first.json.id;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const replay = await call("POST", `${scene.root}/dispatches`, scene.admin, body);
    assert.equal(replay.status, 200, `repetição ${attempt + 1}: ${replay.text}`);
    assert.equal(replay.json.data?.id ?? replay.json.id, firstId, "o mesmo envio");
  }
  const rows = itemsOf(await call("GET", `${scene.root}/dispatches`, scene.admin));
  assert.deepEqual(rows.map((row) => row.sequence).sort(), [1, 2], "a repetição não cria linha");
  // A mesma chave em outra notificação é conflito, e nada nasce lá.
  const other = await seedLetterScene(tenantId, userId, { identity: { name: "Outra Pessoa Sintetica", street: "Rua Outra" } });
  const conflict = await call("POST", `${other.root}/dispatches`, other.admin, body);
  assert.equal(conflict.status, 409, conflict.text);
  assert.equal(conflict.reason, "client_action_conflict");
  assert.equal(itemsOf(await call("GET", `${other.root}/dispatches`, other.admin)).length, 1);
});
