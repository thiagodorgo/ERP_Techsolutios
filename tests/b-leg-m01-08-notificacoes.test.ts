import assert from "node:assert/strict";
import { signAccessToken } from "../src/modules/auth/index.js";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  buildToNotifyItems,
  parseToNotifyQuery,
  parseTrailQuery,
  queryToNotify,
  type ToNotifyCandidate,
  type ToNotifyItem,
  type ToNotifySnapshot,
} from "../src/modules/impound/impound.notification-queue.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { NotificationActorContext, ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { toToNotifyResultDto } from "../src/modules/impound/impound.notifications.dto.js";
import { recordNotificationSweep, resetNotificationSweepStatus } from "../src/modules/impound/impound.notifications.runtime.js";
import { IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS } from "../src/modules/impound/impound.notifications.sweep.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resetReceivedDocumentRuntimeForTests } from "../src/modules/impound/impound.received-document.service.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M01-08 — notificações ao proprietário: as duas filas da organização ("Veículos a Notificar" e "Notificações") e
// os ofícios recebidos por processo. Dados 100% sintéticos (placas e textos inventados).

const MS_PER_DAY = 86_400_000;
const NOW = new Date("2026-11-30T15:00:00.000Z");

function candidate(overrides: Partial<ToNotifyCandidate> = {}): ToNotifyCandidate {
  return {
    processId: randomUUID(),
    plate: "TST1A23",
    brand: "MARCA X",
    model: "MODELO Y",
    color: "CINZA",
    enteredAt: new Date(NOW.getTime() - 12 * MS_PER_DAY),
    processStatus: "ACTIVE_CUSTODY",
    ownerNotifDays: 10,
    noticeEdictDay: 30,
    ...overrides,
  };
}

function trailRow(processId: string, kind: ProcessNotification["kind"], status: ProcessNotification["status"], dueAt: Date): ProcessNotification {
  return { id: randomUUID(), tenantId: "t", processId, kind, status, dueAt, reason: status === "WAIVED" ? "fundamento sintético" : undefined, createdAt: NOW, updatedAt: NOW };
}

// ── (1) fila "Veículos a Notificar" — regra pura ─────────────────────────────────────────────────────────────
test("A1 · a fila mostra cada marco ainda não emitido nem dispensado, com o prazo do regime; emitida/dispensada sai", () => {
  const a = candidate();
  const b = candidate({ plate: "TST9Z99" });
  const snapshot: ToNotifySnapshot = {
    candidates: [a, b],
    notifications: [
      trailRow(a.processId, "OWNER_INITIAL", "DUE", new Date(a.enteredAt.getTime() + 10 * MS_PER_DAY)),
      trailRow(b.processId, "OWNER_INITIAL", "ISSUED", new Date(b.enteredAt.getTime() + 10 * MS_PER_DAY)),
      trailRow(b.processId, "COMPLEMENTARY_EDICT", "WAIVED", new Date(b.enteredAt.getTime() + 30 * MS_PER_DAY)),
    ],
  };
  const items = buildToNotifyItems(snapshot, NOW);
  // a: inicial (vencida há 2 dias, já DEVIDA) + edital complementar (vence em 18 dias). b: nada (emitida + dispensada).
  assert.deepEqual(
    items.map((item) => [item.vehicle.plate, item.kind, item.overdue, item.daysToDue]),
    [
      ["TST1A23", "OWNER_INITIAL", true, -2],
      ["TST1A23", "COMPLEMENTARY_EDICT", false, 18],
    ],
  );
  assert.equal(items[0].notificationStatus, "DUE");
  assert.ok(items[0].notificationId, "a linha DEVIDA carrega a notificação para emitir/dispensar");
  assert.equal(items[1].notificationId, undefined, "marco ainda não devido não tem notificação materializada");
  assert.equal(items[0].dueAt.getTime(), a.enteredAt.getTime() + 10 * MS_PER_DAY);
});

test("A2 · prazo ausente ou zero no regime não fabrica data (o marco não aparece)", () => {
  const items = buildToNotifyItems({ candidates: [candidate({ ownerNotifDays: 0, noticeEdictDay: Number.NaN })], notifications: [] }, NOW);
  assert.equal(items.length, 0);
});

test("T12-6 · a fila preserva fundamento e canal da falha correspondente ao processo e tipo", () => {
  const returned = candidate({ plate: "TST7A15" });
  const returnedFailure: ProcessNotification = {
    ...trailRow(returned.processId, "OWNER_INITIAL", "FAILED", new Date(returned.enteredAt.getTime() + 10 * MS_PER_DAY)),
    channel: "POSTAL",
    reason: "Carta devolvida: endereço não encontrado.",
  };
  const unrelatedFailure: ProcessNotification = {
    ...trailRow(returned.processId, "COMPLEMENTARY_EDICT", "FAILED", new Date(returned.enteredAt.getTime() + 30 * MS_PER_DAY)),
    channel: "SNE",
    reason: "Serviço eletrônico indisponível.",
  };

  const result = queryToNotify({ candidates: [returned], notifications: [returnedFailure, unrelatedFailure] }, { page: 1, pageSize: 25 }, NOW);
  const items = result.items;
  const returnedItem = items.find((item) => item.vehicle.processId === returned.processId && item.kind === "OWNER_INITIAL");
  assert.ok(returnedItem);
  assert.deepEqual(
    {
      reason: (returnedItem as ToNotifyItem & { readonly notificationReason?: string }).notificationReason,
      channel: (returnedItem as ToNotifyItem & { readonly notificationChannel?: string }).notificationChannel,
    },
    { reason: "Carta devolvida: endereço não encontrado.", channel: "POSTAL" },
  );
  const otherKind = items.find((item) => item.kind === "COMPLEMENTARY_EDICT");
  assert.equal(otherKind?.notificationReason, "Serviço eletrônico indisponível.", "o cruzamento inclui o tipo, não só o processo");
  const dto = toToNotifyResultDto(result);
  assert.deepEqual(
    { reason: dto.items[0]?.notificationReason, channel: dto.items[0]?.notificationChannel },
    { reason: "Carta devolvida: endereço não encontrado.", channel: "POSTAL" },
    "a allowlist REST preserva somente fundamento e canal",
  );
  assertNoForbiddenKeys(dto);
});

test("A3 · blocos clicáveis: vencidas, vencem em 7 dias e todas; filtro por janela, tipo e placa digitada de qualquer jeito", () => {
  const overdue = candidate({ plate: "ABC1D23" });
  const soon = candidate({ plate: "XYZ9K88", enteredAt: new Date(NOW.getTime() - 5 * MS_PER_DAY) }); // inicial vence em 5 dias
  const far = candidate({ plate: "QWE4R56", enteredAt: NOW }); // inicial em 10 dias, edital em 30
  const snapshot: ToNotifySnapshot = { candidates: [overdue, soon, far], notifications: [] };

  const all = queryToNotify(snapshot, { page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(all.counts, { overdue: 1, dueSoon: 1, due8To14: 1, due15To21: 1, dueAfter21: 2, all: 6 });
  assert.equal(all.total, 6);

  const onlyOverdue = queryToNotify(snapshot, { window: "overdue", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(onlyOverdue.items.map((item) => item.vehicle.plate), ["ABC1D23"]);

  const onlySoon = queryToNotify(snapshot, { window: "due_soon", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(onlySoon.items.map((item) => [item.vehicle.plate, item.kind]), [["XYZ9K88", "OWNER_INITIAL"]]);

  const byPlate = queryToNotify(snapshot, { plate: "abc-1d23", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(byPlate.items.map((item) => item.vehicle.plate), ["ABC1D23", "ABC1D23"]);
  assert.deepEqual(byPlate.counts, { overdue: 1, dueSoon: 0, due8To14: 0, due15To21: 1, dueAfter21: 0, all: 2 });

  const byKind = queryToNotify(snapshot, { kind: "COMPLEMENTARY_EDICT", page: 1, pageSize: 25 }, NOW);
  assert.equal(byKind.total, 3);

  const page2 = queryToNotify(snapshot, { page: 2, pageSize: 4 }, NOW);
  assert.equal(page2.items.length, 2);
  assert.equal(page2.total, 6);
});

test("A3-faixas · cada janela retorna exatamente os processos dos seus limites (filtro, não só contagem)", () => {
  const days = [7, 8, 13, 14, 15, 20, 21, 22] as const;
  const snapshot: ToNotifySnapshot = {
    candidates: days.map((n) => candidate({ processId: `proc-${n}`, plate: `TST${n}A00`, enteredAt: NOW, ownerNotifDays: n, noticeEdictDay: 0 })),
    notifications: [],
  };
  const ids = (result: { items: readonly ToNotifyItem[] }) => result.items.map((item) => item.vehicle.processId);

  const parsed = parseToNotifyQuery({ window: "due_8_14", page: "1", pageSize: "25" });
  const band8to14 = queryToNotify(snapshot, parsed, NOW);
  assert.deepEqual(ids(band8to14), ["proc-8", "proc-13", "proc-14"], "8 e 14 entram; 7 e 15 ficam fora");
  assert.equal(band8to14.total, 3);

  const band15to21 = queryToNotify(snapshot, { window: "due_15_21", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(ids(band15to21), ["proc-15", "proc-20", "proc-21"], "15 e 21 entram; 14 e 22 ficam fora");
  assert.equal(band15to21.total, 3);

  const after21 = queryToNotify(snapshot, { window: "due_after_21", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(ids(after21), ["proc-22"], "21 não entra em >21; 22 entra");
  assert.equal(after21.total, 1);

  const soon = queryToNotify(snapshot, { window: "due_soon", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(ids(soon), ["proc-7"]);
  assert.equal(queryToNotify(snapshot, { window: "overdue", page: 1, pageSize: 25 }, NOW).total, 0);

  const all = queryToNotify(snapshot, { page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(all.counts, { overdue: 0, dueSoon: 1, due8To14: 3, due15To21: 3, dueAfter21: 1, all: 8 });

  const page1 = queryToNotify(snapshot, { window: "due_8_14", page: 1, pageSize: 2 }, NOW);
  assert.deepEqual(ids(page1), ["proc-8", "proc-13"]);
  assert.equal(page1.total, 3, "total é da janela inteira, não da página");
  const page2 = queryToNotify(snapshot, { window: "due_8_14", page: 2, pageSize: 2 }, NOW);
  assert.deepEqual(ids(page2), ["proc-14"]);

  const byPlate = queryToNotify(snapshot, { window: "due_8_14", plate: "tst-13a00", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(ids(byPlate), ["proc-13"], "placa intersecta a janela");
  assert.equal(byPlate.counts.due8To14, 1, "contagem respeita a placa");
});

test("A3-faixas-kind · a janela intersecta o tipo do marco (edital complementar, não a inicial)", () => {
  const snapshot: ToNotifySnapshot = {
    candidates: [
      candidate({ processId: "proc-duplo", plate: "TST90A00", enteredAt: NOW, ownerNotifDays: 10, noticeEdictDay: 13 }),
      candidate({ processId: "proc-so-inicial", plate: "TST91A00", enteredAt: NOW, ownerNotifDays: 13, noticeEdictDay: 0 }),
    ],
    notifications: [],
  };
  const edicts = queryToNotify(snapshot, { window: "due_8_14", kind: "COMPLEMENTARY_EDICT", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(edicts.items.map((item) => [item.vehicle.processId, item.kind]), [["proc-duplo", "COMPLEMENTARY_EDICT"]]);
  assert.equal(edicts.total, 1);
  assert.equal(edicts.counts.due8To14, 1, "contagem da janela respeita o tipo");
  const initials = queryToNotify(snapshot, { window: "due_8_14", kind: "OWNER_INITIAL", page: 1, pageSize: 25 }, NOW);
  assert.deepEqual(initials.items.map((item) => item.vehicle.processId), ["proc-duplo", "proc-so-inicial"]);
});

test("A4 · querystring inválida responde 400 com motivo estável", () => {
  const reasons = (fn: () => unknown) => {
    try {
      fn();
      return "passou";
    } catch (error) {
      return (error as { reason: string; statusCode: number }).statusCode + ":" + (error as { reason: string }).reason;
    }
  };
  assert.equal(reasons(() => parseToNotifyQuery({ window: "amanha" })), "400:invalid_window");
  assert.equal(reasons(() => parseToNotifyQuery({ kind: "QUALQUER" })), "400:invalid_kind");
  assert.equal(reasons(() => parseToNotifyQuery({ pageSize: "1000" })), "400:invalid_pagination");
  assert.equal(reasons(() => parseTrailQuery({ status: "INVENTADA" })), "400:invalid_status");
  assert.equal(reasons(() => parseTrailQuery({ page: "0" })), "400:invalid_pagination");
  assert.equal(reasons(() => parseToNotifyQuery({ page: "100000000000000000000" })), "400:invalid_pagination");
  assert.equal(reasons(() => parseTrailQuery({ page: "1000001" })), "400:invalid_pagination");
  assert.deepEqual(parseTrailQuery({ status: "issued", kind: "owner_initial" }), { status: "ISSUED", kind: "OWNER_INITIAL", plate: undefined, page: 1, pageSize: 25 });
  assert.equal(parseTrailQuery({ page: "1000000" }).page, 1_000_000, "teto da página permite 1.000.000");
});

// ── (2) serviço em memória: varredura → fila → emissão → trilha, por organização ───────────────────────────
async function openProcess(tenantId: string, t0: Date, scope: "PUBLIC_AGREEMENT" | "PRIVATE_CONTRACT" = "PUBLIC_AGREEMENT"): Promise<string> {
  const profileId = randomUUID();
  const process = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade sintética",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
  });
  await getMemoryImpoundRepositoryForTests().applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: {
      type: "STATUS_CHANGE",
      payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null },
      occurredAt: t0,
      actorId: undefined,
    },
  });
  getMemoryNotificationRepositoryForTests().setProfileForTests(tenantId, profileId, { scope, ownerNotifDays: 10, noticeEdictDay: 30 });
  return process.id;
}

function actor(tenantId: string): NotificationActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:notify"] };
}

test("A5 · prazo vencendo aparece na fila; emitir tira da fila e fica na trilha; perfil privado não corre o rito; outra organização não vê", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const service = createMemoryNotificationService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const now = new Date();
  const publicProcess = await openProcess(tenantA, new Date(now.getTime() - 12 * MS_PER_DAY));
  await openProcess(tenantA, new Date(now.getTime() - 12 * MS_PER_DAY), "PRIVATE_CONTRACT");
  await service.markDueProcess(tenantA, publicProcess, now);

  const before = await service.listToNotify(actor(tenantA), {}, now);
  assert.equal(before.counts.overdue, 1, "a notificação inicial vencida está na fila");
  const due = before.items.find((item) => item.kind === "OWNER_INITIAL");
  assert.ok(due?.notificationId);
  assert.equal(due?.vehicle.processId, publicProcess);
  assert.ok(before.items.every((item) => item.vehicle.processId === publicProcess), "o processo de perfil privado não entra");

  await service.issue(actor(tenantA), publicProcess, due!.notificationId!, { channel: "POSTAL" });
  const after = await service.listToNotify(actor(tenantA), {}, now);
  assert.equal(after.items.some((item) => item.kind === "OWNER_INITIAL"), false, "emitida sai da fila");

  const trail = await service.listTrail(actor(tenantA), {});
  assert.deepEqual(trail.counts, { DUE: 0, ISSUED: 1, WAIVED: 0, FAILED: 0 });
  assert.equal(trail.items[0].notification.status, "ISSUED");
  assert.equal(trail.items[0].vehicle.processId, publicProcess);

  const issuedOnly = await service.listTrail(actor(tenantA), { status: "DUE" });
  assert.equal(issuedOnly.total, 0);

  const other = await service.listToNotify(actor(tenantB), {}, now);
  assert.equal(other.total, 0, "a organização B não vê a fila da A");
  const otherTrail = await service.listTrail(actor(tenantB), {});
  assert.equal(otherTrail.total, 0, "a organização B não vê a trilha da A");
  assert.deepEqual(otherTrail.counts, { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 });
});

test("A5b · emissão devida aprende o canal da organização e não vaza entre organizações", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const service = createMemoryNotificationService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const now = new Date();
  const processId = await openProcess(tenantA, new Date(now.getTime() - 12 * MS_PER_DAY));
  await service.markDueProcess(tenantA, processId, now);
  const due = (await service.listToNotify(actor(tenantA), {}, now)).items.find((item) => item.kind === "OWNER_INITIAL");
  assert.ok(due?.notificationId, "o fluxo devido materializa a notificação antes da emissão");
  const issued = await service.issue(actor(tenantA), processId, due.notificationId, { channel: "SNE", issuedAt: now.toISOString() });
  assert.equal(issued.status, "ISSUED");
  assert.equal(issued.channel, "SNE");

  const ownQueue = await service.listToNotify(actor(tenantA), {}, now);
  assert.equal(ownQueue.items.some((item) => item.kind === "OWNER_INITIAL"), false);
  assert.equal(ownQueue.preferredChannel, "SNE");
  assert.equal((await service.listToNotify(actor(tenantB), {}, now)).preferredChannel, undefined);
});

test("A3-varredura · horário da fila vem do registro do sweep por organização (null antes; T e T+1h depois; substitui)", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const service = createMemoryNotificationService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const now = new Date();
  try {
    const before = toToNotifyResultDto(await service.listToNotify(actor(tenantA), {}, now));
    assert.equal(before.lastAutomaticRefreshAt, null, "sem varredura registrada não há horário");
    assert.equal(before.nextAutomaticRefreshAt, null);

    const first = new Date("2026-11-30T12:00:00.000Z");
    recordNotificationSweep(tenantA, first, IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS);
    const after = toToNotifyResultDto(await service.listToNotify(actor(tenantA), {}, now));
    assert.equal(after.lastAutomaticRefreshAt, first.toISOString());
    assert.equal(after.nextAutomaticRefreshAt, new Date(first.getTime() + IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS).toISOString(), "próxima = última + intervalo");

    const other = toToNotifyResultDto(await service.listToNotify(actor(tenantB), {}, now));
    assert.equal(other.lastAutomaticRefreshAt, null, "organização sem varredura continua sem horário");
    assert.equal(other.nextAutomaticRefreshAt, null);

    const second = new Date("2026-11-30T13:00:00.000Z");
    recordNotificationSweep(tenantA, second, IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS);
    const replaced = toToNotifyResultDto(await service.listToNotify(actor(tenantA), {}, now));
    assert.equal(replaced.lastAutomaticRefreshAt, second.toISOString(), "novo registro substitui o anterior");
    assert.equal(replaced.nextAutomaticRefreshAt, new Date(second.getTime() + IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS).toISOString());
  } finally {
    resetNotificationSweepStatus();
  }
});

// ── (3) rotas no app real (memória): permissão, organização e ofícios ───────────────────────────────────────
test("A6 · rotas das filas: 403 sem impound:read; 200 com; a organização vem do ator (B não vê A)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const processId = await openProcess(seed.tenantA.id, new Date(Date.now() - 12 * MS_PER_DAY));
    await createMemoryNotificationService().markDueProcess(seed.tenantA.id, processId, new Date());

    for (const path of ["/api/v1/impound-notifications", "/api/v1/impound-notifications/to-notify"]) {
      const denied = await requestJson(baseUrl, path, { headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:notify"]) });
      assert.equal(denied.status, 403, path);
      assert.equal(denied.body.error.reason, "permission_required");
    }

    const queue = await requestJson(baseUrl, "/api/v1/impound-notifications/to-notify", { headers: authHeaders(seed.tenantA, seed.operatorA, "operator") });
    assert.equal(queue.status, 200);
    assert.equal(queue.body.counts.overdue, 1);
    const first = queue.body.items[0];
    assert.equal(first.kind, "OWNER_INITIAL");
    assert.equal(first.kindLabel, "Notificação inicial ao proprietário");
    assert.equal(first.notificationStatusLabel, "Devida");
    assertNoForbiddenKeys(queue.body);

    const futureProcess = await openProcess(seed.tenantA.id, new Date());
    const earlyPath = `/api/v1/impound-processes/${futureProcess}/notifications/issue-early`;
    for (const headers of [
      authHeaders(seed.tenantA, seed.operatorA, "operator"),
      authHeaders(seed.tenantB, seed.adminB),
      authHeaders(seed.tenantA, seed.adminA),
    ]) {
      const removed = await requestJson(baseUrl, earlyPath, { method: "POST", headers, body: { kind: "OWNER_INITIAL", channel: "POSTAL" } });
      assert.equal(removed.status, 404, "a operação antecipada retirada não é publicada para nenhum ator");
    }
    assert.equal((await createMemoryNotificationService().list(actor(seed.tenantA.id), futureProcess)).length, 0, "a rota retirada não altera a trilha");

    const trail = await requestJson(baseUrl, "/api/v1/impound-notifications?status=DUE", { headers: authHeaders(seed.tenantA, seed.adminA) });
    assert.equal(trail.status, 200);
    assert.equal(trail.body.total, 1);
    assert.equal(trail.body.counts.DUE, 1);
    assert.equal(trail.body.items[0].vehicle.processId, processId);
    assertNoForbiddenKeys(trail.body);

    const bad = await requestJson(baseUrl, "/api/v1/impound-notifications?status=INVENTADA", { headers: authHeaders(seed.tenantA, seed.adminA) });
    assert.equal(bad.status, 400);

    // Header de organização de outro tenant não amplia nada: o admin da B só vê a B.
    const otherQueue = await requestJson(baseUrl, "/api/v1/impound-notifications/to-notify", { headers: authHeaders(seed.tenantB, seed.adminB) });
    assert.equal(otherQueue.body.total, 0);
    const otherTrail = await requestJson(baseUrl, "/api/v1/impound-notifications", { headers: authHeaders(seed.tenantB, seed.adminB) });
    assert.equal(otherTrail.body.total, 0);
  });
});

test("A7 · ofício recebido: registrar (impound:notify), listar com data/descrição/prazo, anular com motivo some da lista e fica na trilha", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const processId = await openProcess(seed.tenantA.id, new Date(Date.now() - 3 * MS_PER_DAY));
    const base = `/api/v1/impound-processes/${processId}/received-documents`;
    const admin = authHeaders(seed.tenantA, seed.adminA);

    // operator tem impound:read mas não impound:notify → não registra nem anula.
    const operatorCreate = await requestJson(baseUrl, base, { method: "POST", headers: authHeaders(seed.tenantA, seed.operatorA, "operator"), body: { receivedOn: "2026-11-02", description: "Ofício sintético" } });
    assert.equal(operatorCreate.status, 403);
    assert.equal(operatorCreate.body.error.reason, "permission_required");
    const readOnlyList = await requestJson(baseUrl, base, { headers: authHeaders(seed.tenantA, seed.operatorA, "operator") });
    assert.equal(readOnlyList.status, 200);
    const noReadList = await requestJson(baseUrl, base, { headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:notify"]) });
    assert.equal(noReadList.status, 403);

    const created = await requestJson(baseUrl, base, {
      method: "POST",
      headers: admin,
      body: { receivedOn: "2026-11-02", description: "Ofício sintético 0001 pedindo informações do veículo", sender: "Órgão sintético", responseDueOn: "2026-11-10" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.receivedOn, "2026-11-02");
    assert.equal(created.body.data.responseDueOn, "2026-11-10");
    assert.equal(created.body.data.responseState, "OVERDUE", "prazo de resposta já passou (selo âmbar)");
    assert.equal(created.body.data.voided, false);
    assertNoForbiddenKeys(created.body);
    const documentId = created.body.data.id as string;

    const second = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2026-11-05", description: "Ofício sintético 0002" } });
    assert.equal(second.status, 201);
    assert.equal(second.body.data.responseState, "NONE");

    const listed = await requestJson(baseUrl, base, { headers: admin });
    assert.deepEqual(listed.body.items.map((item: { receivedOn: string }) => item.receivedOn), ["2026-11-05", "2026-11-02"], "mais recente primeiro");

    const noReason = await requestJson(baseUrl, `${base}/${documentId}/void`, { method: "POST", headers: admin, body: { reason: "  " } });
    assert.equal(noReason.status, 422);
    assert.equal(noReason.body.error.reason, "reason_required");
    const operatorVoid = await requestJson(baseUrl, `${base}/${documentId}/void`, { method: "POST", headers: authHeaders(seed.tenantA, seed.operatorA, "operator"), body: { reason: "x" } });
    assert.equal(operatorVoid.status, 403);

    const voided = await requestJson(baseUrl, `${base}/${documentId}/void`, { method: "POST", headers: admin, body: { reason: "Lançado no processo errado" } });
    assert.equal(voided.status, 200);
    assert.equal(voided.body.data.voided, true);
    assert.equal(voided.body.data.voidReason, "Lançado no processo errado");
    assert.equal(voided.body.data.responseState, "NONE");

    const again = await requestJson(baseUrl, `${base}/${documentId}/void`, { method: "POST", headers: admin, body: { reason: "de novo" } });
    assert.equal(again.status, 409);

    const afterVoid = await requestJson(baseUrl, base, { headers: admin });
    assert.deepEqual(afterVoid.body.items.map((item: { id: string }) => item.id), [second.body.data.id], "o anulado some da lista");
    const withVoided = await requestJson(baseUrl, `${base}?includeVoided=true`, { headers: admin });
    const kept = withVoided.body.items.find((item: { id: string }) => item.id === documentId);
    assert.ok(kept, "o anulado continua consultável (trilha)");
    assert.equal(kept.voidReason, "Lançado no processo errado");
    assert.equal(kept.voidedBy, seed.adminA.id);
  });
});

test("A8 · ofício: datas validadas no dia de São Paulo e outra organização recebe 404", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const processId = await openProcess(seed.tenantA.id, new Date(Date.now() - 3 * MS_PER_DAY));
    const base = `/api/v1/impound-processes/${processId}/received-documents`;
    const admin = authHeaders(seed.tenantA, seed.adminA);

    const future = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2999-01-01", description: "x" } });
    assert.equal(future.status, 422);
    assert.equal(future.body.error.reason, "received_on_in_future");
    const before = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2026-11-10", responseDueOn: "2026-11-09", description: "x" } });
    assert.equal(before.status, 422);
    assert.equal(before.body.error.reason, "response_before_received");
    const invalid = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2026-02-30", description: "x" } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_date");
    const empty = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2026-11-02", description: "  " } });
    assert.equal(empty.status, 400);

    const created = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2026-11-02", description: "Ofício sintético" } });
    assert.equal(created.status, 201);

    const otherAdmin = authHeaders(seed.tenantB, seed.adminB);
    const otherList = await requestJson(baseUrl, base, { headers: otherAdmin });
    assert.equal(otherList.status, 404);
    const otherCreate = await requestJson(baseUrl, base, { method: "POST", headers: otherAdmin, body: { receivedOn: "2026-11-02", description: "x" } });
    assert.equal(otherCreate.status, 404);
    const otherVoid = await requestJson(baseUrl, `${base}/${created.body.data.id}/void`, { method: "POST", headers: otherAdmin, body: { reason: "x" } });
    assert.equal(otherVoid.status, 404);
  });
});

test("A9 · arquivo do ofício pelo módulo de anexos: permissões do eixo do ofício e posse por organização", async () => {
  resetImpoundRuntimeForTests();
  resetReceivedDocumentRuntimeForTests();
  const { createDefaultAttachmentEntityResolver, resetAttachmentEntityResolverForTests } = await import("../src/modules/attachments/attachment-entity-resolver.js");
  const { createMemoryReceivedDocumentService } = await import("../src/modules/impound/impound.received-document.service.js");
  resetAttachmentEntityResolverForTests();
  const descriptor = createDefaultAttachmentEntityResolver().descriptorFor("impound_received_document");
  assert.ok(descriptor, "entity_type registrado");
  assert.equal(descriptor.permRead, "impound:read");
  assert.equal(descriptor.permCreate, "impound:notify");
  assert.equal(descriptor.permUpdate, "impound:notify");

  const tenantA = randomUUID();
  const processId = await openProcess(tenantA, new Date(Date.now() - MS_PER_DAY));
  const ownerActor = { tenantId: tenantA, userId: randomUUID(), roles: ["manager" as const], permissions: ["impound:read" as const, "impound:notify" as const] };
  const document = await createMemoryReceivedDocumentService().create(ownerActor, processId, { receivedOn: "2026-11-02", description: "Ofício sintético" });
  assert.deepEqual(await descriptor.get(ownerActor, document.id), { id: document.id });
  const stranger = { ...ownerActor, tenantId: randomUUID() };
  assert.equal(await descriptor.get(stranger, document.id), undefined, "fora da organização = sem posse (404)");
});

test("A10 · ofício anulado recusa anexar e excluir arquivo no backend; o arquivo original continua baixável", async () => {
  const { resetAttachmentRuntimeForTests } = await import("../src/modules/attachments/attachment.service.js");
  const { resetAttachmentEntityResolverForTests } = await import("../src/modules/attachments/attachment-entity-resolver.js");
  resetAttachmentRuntimeForTests();
  resetAttachmentEntityResolverForTests();

  await withApi(async ({ baseUrl, seed }) => {
    const processId = await openProcess(seed.tenantA.id, new Date(Date.now() - 3 * MS_PER_DAY));
    const base = `/api/v1/impound-processes/${processId}/received-documents`;
    const admin = authHeaders(seed.tenantA, seed.adminA);

    const created = await requestJson(baseUrl, base, { method: "POST", headers: admin, body: { receivedOn: "2026-11-02", description: "Ofício sintético" } });
    assert.equal(created.status, 201);
    const documentId = created.body.data.id as string;

    const { tenantA, adminA } = seed;
    const token = await signAccessToken({ user_id: adminA.id, tenant_id: tenantA.id, email: adminA.email, roles: ["tenant_admin"] });
    const attachmentSession = { authorization: `Bearer ${token}` };
    const pdf = Buffer.from("%PDF-1.4\n% oficio sintetico\n");
    const upload = await uploadAttachment(baseUrl, attachmentSession, "impound_received_document", documentId, "oficio.pdf", pdf, "application/pdf");
    assert.equal(upload.status, 201, JSON.stringify(upload.body));
    const attachmentId = upload.body.data.id as string;

    const downloadBefore = await fetch(`${baseUrl}/api/v1/attachments/${attachmentId}/download`, { headers: attachmentSession });
    assert.equal(downloadBefore.status, 200);
    assert.deepEqual(Buffer.from(await downloadBefore.arrayBuffer()), pdf, "download devolve os bytes originais");

    const voided = await requestJson(baseUrl, `${base}/${documentId}/void`, { method: "POST", headers: admin, body: { reason: "Lançado no processo errado" } });
    assert.equal(voided.status, 200);
    assert.equal(voided.body.data.voided, true);

    const uploadAfterVoid = await uploadAttachment(baseUrl, attachmentSession, "impound_received_document", documentId, "oficio-apos-anular.pdf", pdf, "application/pdf");
    assert.equal(uploadAfterVoid.status, 409, "anulado recusa anexar: " + JSON.stringify(uploadAfterVoid.body));
    assert.equal(uploadAfterVoid.body.error.reason, "entity_voided");

    const deleteAfterVoid = await requestJson(baseUrl, `/api/v1/attachments/${attachmentId}`, { method: "DELETE", headers: attachmentSession });
    assert.equal(deleteAfterVoid.status, 409, "anulado recusa excluir arquivo: " + JSON.stringify(deleteAfterVoid.body));
    assert.equal(deleteAfterVoid.body.error.reason, "entity_voided");

    const downloadAfter = await fetch(`${baseUrl}/api/v1/attachments/${attachmentId}/download`, { headers: attachmentSession });
    assert.equal(downloadAfter.status, 200, "o arquivo original continua baixável");
    assert.deepEqual(Buffer.from(await downloadAfter.arrayBuffer()), pdf, "o arquivo original não foi apagado do disco");
  });
});

// ── infraestrutura do app em memória ─────────────────────────────────────────────────────────────────────────
type SeedData = { tenantA: Tenant; tenantB: Tenant; adminA: User; adminB: User; operatorA: User };

const FORBIDDEN_KEYS = /^(tenantId|tenant_id|storageKey|storage_key|fileUrl|file_url|path|bucket|token|base64)$/;

function assertNoForbiddenKeys(value: unknown, trail = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoForbiddenKeys(entry, `${trail}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!FORBIDDEN_KEYS.test(key), `chave proibida na resposta: ${trail}.${key}`);
      assertNoForbiddenKeys(child, `${trail}.${key}`);
    }
  }
}

async function withApi(callback: (context: { baseUrl: string; seed: SeedData }) => Promise<void>): Promise<void> {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReceivedDocumentRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização sintética A" });
  const tenantB = core.createTenant({ name: "Organização sintética B" });
  const seed: SeedData = {
    tenantA,
    tenantB,
    adminA: core.createUser({ tenantId: tenantA.id, name: "Admin A", email: "m0108-admin-a@example.com", roles: ["tenant_admin"] }),
    adminB: core.createUser({ tenantId: tenantB.id, name: "Admin B", email: "m0108-admin-b@example.com", roles: ["tenant_admin"] }),
    operatorA: core.createUser({ tenantId: tenantA.id, name: "Operador A", email: "m0108-operator-a@example.com", roles: ["operator"] }),
  };
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetImpoundRuntimeForTests();
    resetNotificationRuntimeForTests();
    resetReceivedDocumentRuntimeForTests();
  }
}

function authHeaders(tenant: Tenant, user: User, role = "tenant_admin", permissions?: readonly string[]): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function uploadAttachment(
  baseUrl: string,
  headers: Record<string, string>,
  entityType: string,
  entityId: string,
  fileName: string,
  content: Buffer,
  mimeType: string,
) {
  const form = new FormData();
  form.append("entity_type", entityType);
  form.append("entity_id", entityId);
  form.append("file", new Blob([content], { type: mimeType }), fileName);
  const response = await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", headers, body: form });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
