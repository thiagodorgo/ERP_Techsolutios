// B-SAIDA-SEM-AUTORIZACAO: reparo e troca em memória. A rota de troca usa audiência e emissor injetados.
// A audiência persistida e a cadência semanal são verificadas em b-avisos-saida-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createExitSamePersonNotice,
  createRepairOverdueNotice,
  overdueDays,
  overdueWeek,
  type YardApproversInput,
} from "../src/modules/impound/impound-exit.notifications.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { getMemoryPresentationRepositoryForTests, resetPresentationRuntimeForTests } from "../src/modules/impound/impound.presentation.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import type { CreateNotificationInput } from "../src/modules/notifications/notification.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

const MS_PER_DAY = 86_400_000;

async function resetAll(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPresentationRuntimeForTests();
  resetAttachmentRuntimeForTests();
  return randomUUID();
}

function actor(tenantId: string): { tenantId: string; userId: string; permissions: string[] } {
  return { tenantId, userId: randomUUID(), permissions: ["impound:read", "impound:transition", "release:approve", "legacy_archive:read_people"] };
}

async function seedProcess(tenantId: string, yardId?: string): Promise<string> {
  const now = new Date();
  const processId = randomUUID();
  const process: ImpoundProcess = {
    id: processId,
    tenantId,
    yardId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - 3_600_000),
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
  };
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  return processId;
}

// for-repair/start (monta) → release/approve → for-repair/start (transiciona = SAÍDA). Devolve o releaseId.
async function exitForRepair(
  release: ReturnType<typeof createMemoryReleaseService>,
  who: { tenantId: string; userId: string; permissions: string[] },
  processId: string,
  deadlineDays = 30,
): Promise<{ releaseId: string; deadline: Date }> {
  const deadline = new Date(Date.now() + deadlineDays * MS_PER_DAY);
  await release.startForRepair(who, processId, { recipient_name: "Quem retira", repair_deadline: deadline.toISOString() });
  await release.approve(who, processId, { authority_reference: "OFICIO-REP-2026-01", ...(await attachReleaseDocument(who, processId)) });
  const { view, transitioned } = await release.startForRepair(who, processId, {});
  assert.equal(transitioned, true, "a segunda chamada transiciona para RELEASED_FOR_REPAIR");
  return { releaseId: view.release.id, deadline };
}

async function obligationFor(tenantId: string, releaseId: string) {
  const listed = await getMemoryPresentationRepositoryForTests().list({ tenantId, limit: 100, offset: 0, now: new Date() });
  return listed.items.find((item) => item.presentation.releaseId === releaseId)?.presentation;
}

test("T-AV-01 (memória): a saída para reparo cria a obrigação com o prazo da liberação, e a saída recusada não cria", async () => {
  const tenantId = await resetAll();
  const who = actor(tenantId);

  // Saída bem-sucedida cria a obrigação, com o prazo da liberação e sem duplicar.
  const p1 = await seedProcess(tenantId);
  const release = createMemoryReleaseService();
  const { releaseId, deadline } = await exitForRepair(release, who, p1);
  const created = await obligationFor(tenantId, releaseId);
  assert.ok(created, "cria a obrigação na saída para reparo");
  assert.equal(created.dueAt.getTime(), deadline.getTime(), "due_at é o prazo da liberação");
  // Reusar a inserção: a segunda tentativa de criar a mesma obrigação não duplica.
  await getMemoryPresentationRepositoryForTests().createFromForRepairRelease({ tenantId, processId: p1, actorId: who.userId });
  const again = (await getMemoryPresentationRepositoryForTests().list({ tenantId, limit: 100, offset: 0, now: new Date() })).items.filter((i) => i.presentation.releaseId === releaseId);
  assert.equal(again.length, 1, "a mesma liberação não cria segunda obrigação");

  // Saída recusada (sem autoridade) não cria obrigação.
  const p2 = await seedProcess(tenantId);
  await release.startForRepair(who, p2, { recipient_name: "Quem retira", repair_deadline: new Date(Date.now() + 30 * MS_PER_DAY).toISOString() });
  await assert.rejects(
    release.startForRepair(who, p2, {}),
    (error: unknown) => (error as { reason?: string }).reason === "release_authority_missing",
  );
  const all = await getMemoryPresentationRepositoryForTests().list({ tenantId, limit: 100, offset: 0, now: new Date() });
  assert.equal(all.items.filter((i) => i.presentation.processId === p2).length, 0, "saída recusada não cria obrigação");
});

test("T-AV-02 (memória): a volta fecha a obrigação aberta da liberação, com quem apresentou", async () => {
  const tenantId = await resetAll();
  const who = actor(tenantId);
  const p = await seedProcess(tenantId);
  const release = createMemoryReleaseService();
  const { releaseId } = await exitForRepair(release, who, p);
  const before = await obligationFor(tenantId, releaseId);
  assert.ok(before && !before.presentedAt, "antes da volta a obrigação está aberta");

  await release.returnFromRepair(who, p);
  const after = await obligationFor(tenantId, releaseId);
  assert.ok(after?.presentedAt, "a volta fecha a obrigação");
  assert.equal(after.presentedBy, who.userId, "quem apresentou é quem retornou");
});

test("T-AV-06 (memória): aviso de mesma pessoa em `…/exits` sai para os outros, nunca para o autor", async () => {
  const input = { tenantId: randomUUID(), processId: randomUUID(), exitId: randomUUID(), authorId: randomUUID() };
  const sent: any[] = [];
  let seen: { excludeUserId?: string; authorId?: string } | undefined;
  const notifications = async () => ({ createManyNotifications: async (entries: readonly any[]) => (sent.push(...entries), []) });
  await createExitSamePersonNotice({
    readAudience: async (aud) => {
      seen = aud;
      return { plate: "ABC1D23", approverName: "Fulana", recipientUserIds: ["u1", "u2"], yardTimezone: "America/Sao_Paulo" };
    },
    notifications,
  })(input);
  assert.equal(seen?.excludeUserId, input.authorId, "o autor é passado como excluído");
  assert.equal(seen?.authorId, input.authorId);
  assert.deepEqual(sent.map((item) => [item.recipientUserId, item.message, item.idempotencyKey, item.sourceType, item.sourceId]), ["u1", "u2"].map((user) => [
    user,
    "Fulana conferiu o sistema antigo e autorizou a saída do veículo ABC1D23.",
    `exit_same_person:${input.exitId}`,
    "impound_exit",
    input.exitId,
  ]));
  assert.ok(sent.every((item) => item.recipientUserId !== input.authorId), "o autor não recebe o aviso");
});

test("T-AV-06 (memória): sem destinatário o serviço não abre, e a audiência sem autor não muda a lista", async () => {
  const input = { tenantId: randomUUID(), processId: randomUUID(), exitId: randomUUID(), authorId: randomUUID() };
  await createExitSamePersonNotice({
    readAudience: async () => ({ plate: "ABC1D23", approverName: "Fulana", recipientUserIds: [], yardTimezone: "America/Sao_Paulo" }),
    notifications: async () => assert.fail("sem destinatário não abre o serviço"),
  })(input);
});

test("T-AV-03 (cadência pura): semana e dias de atraso; a mensagem cobre o dia do vencimento (n=0)", async () => {
  const due = new Date("2026-12-25T12:00:00.000Z");
  assert.equal(overdueWeek(due, new Date("2026-12-25T13:00:00.000Z")), 0);
  assert.equal(overdueWeek(due, new Date("2026-12-26T00:00:00.000Z")), 0);
  assert.equal(overdueWeek(due, new Date("2026-12-31T23:59:00.000Z")), 0);
  assert.equal(overdueWeek(due, new Date("2027-01-01T12:00:00.000Z")), 1);
  assert.equal(overdueDays(due, new Date("2026-12-25T13:00:00.000Z")), 0);
  assert.equal(overdueDays(due, new Date("2026-12-30T00:00:00.000Z")), 4);

  let sent: any[] = [];
  const notifications = async () => ({ createManyNotifications: async (entries: readonly any[]) => (sent.push(...entries), []) });
  const notice = createRepairOverdueNotice({ readAudience: async () => ({ plate: "ABC1D23", approverName: null, recipientUserIds: ["u1"], yardTimezone: "America/Sao_Paulo" }), notifications });
  await notice({ tenantId: randomUUID(), processId: randomUUID(), presentationId: "pres-1", dueAt: due, now: new Date("2026-12-25T13:00:00.000Z") });
  assert.match(sent[0].message, /devia ter voltado em 25\/12\/2026 e ainda não voltou\.$/);
  assert.match(sent[0].idempotencyKey, /repair_overdue:pres-1:2026-12-25T12:00:00\.000Z:0$/);
});

async function transferScenario(t: TestContext, emit: (entries: readonly CreateNotificationInput[]) => void) {
  const tenantId = await resetAll();
  resetYardRuntimeForTests();
  const who = actor(tenantId);
  const other = actor(tenantId);
  const originApprovers = [who.userId, other.userId, randomUUID()];
  const destinationApprover = randomUUID();
  const repo = getMemoryImpoundRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const createYard = (name: string) => yards.createYard({ tenantId, name, address: "Rua", timezone: "America/Sao_Paulo" });
  const from = await createYard("Origem");
  const to = await createYard("Destino");
  const area = await yards.createArea({ tenantId, yardId: to.id, kind: "BLOCK", name: "Quadra" });
  const audiences: YardApproversInput[] = [];
  const notice = createExitSamePersonNotice({
    readAudience: async (input) => {
      audiences.push(input);
      const users = input.yardId === from.id ? originApprovers : [destinationApprover];
      return { plate: "ABC1D23", approverName: "Supervisão", recipientUserIds: users.filter((id) => id !== input.excludeUserId), yardTimezone: from.timezone };
    },
    notifications: async () => ({ createManyNotifications: async (entries) => { emit(entries); return []; } }),
  });
  const service = new ImpoundService(repo, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, notice);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createImpoundRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function start(code: string, checkedBy: string, samePersonReason?: string) {
    const processId = await seedProcess(tenantId, from.id);
    const spot = await yards.createSpot({ tenantId, areaId: area.id, code });
    getMemoryReleaseRepositoryForTests().setLegacyBilledPeriodForTests(tenantId, processId, { legacyMapped: false, checkedBy: [checkedBy] });
    const document = await attachReleaseDocument(who, processId);
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": who.userId, "x-role": "tenant_admin" },
      body: JSON.stringify({
        ...document, document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-TESTE",
        destination_type: "SAME_TENANT_YARD", destination_yard_id: to.id, destination_spot_id: spot.id,
        exit_at: new Date().toISOString(), reason: "Troca de pátio", same_person_reason: samePersonReason,
      }),
    });
    const body = await response.json() as { data?: { id: string }; error?: { reason: string } };
    return { status: response.status, body, processId };
  }

  return { tenantId, who, other, from, originApprovers, audiences, repo, start };
}

test("T-AV-06 (memória): início da troca responde 201 e avisa uma vez cada outro autorizador da origem", async (t) => {
  const sent: CreateNotificationInput[] = [];
  const { tenantId, who, other, from, originApprovers, audiences, start } = await transferScenario(t, (entries) => sent.push(...entries));
  const motive = "Somente uma pessoa no plantão";
  const same = await start("1", who.userId, motive);
  assert.equal(same.status, 201, JSON.stringify(same.body));
  assert.ok(same.body.data);
  const transferId = same.body.data.id;
  assert.deepEqual(sent.map((item) => [item.recipientUserId, item.idempotencyKey, item.sourceId]),
    originApprovers.slice(1).map((id) => [id, `exit_same_person:${transferId}`, transferId]));
  assert.deepEqual(audiences, [{ tenantId, processId: same.processId, yardId: from.id, excludeUserId: who.userId, authorId: who.userId }]);
  assert.ok(sent.every((item) => !item.message.includes(motive)));

  const different = await start("2", other.userId, motive);
  assert.equal(different.status, 201, JSON.stringify(different.body));
  const refused = await start("3", who.userId);
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error?.reason, "release_second_person_required");
  assert.equal(audiences.length, 1, "pessoas diferentes e início recusado não consultam audiência");
  assert.equal(sent.length, 2);
});

test("T-AV-07 (memória): falha do emissor acontece após gravar e o início da troca responde 201", async (t) => {
  const attempted: CreateNotificationInput[] = [];
  let committed: Promise<unknown> | undefined;
  const { tenantId, who, from, repo, start } = await transferScenario(t, (entries) => {
    attempted.push(...entries);
    const { sourceId, metadata } = entries[0];
    committed = repo.findYardTransfer(tenantId, String(metadata?.processId), String(sourceId));
    throw new Error("Emissor indisponível");
  });
  const reply = await start("1", who.userId, "Somente uma pessoa no plantão");
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  assert.ok(reply.body.data);
  assert.equal(attempted.length, 2, "o emissor foi chamado");
  const persisted = await repo.findYardTransfer(tenantId, reply.processId, reply.body.data.id);
  assert.equal(persisted?.status, "IN_TRANSIT");
  assert.equal(persisted.fromYardId, from.id);
  assert.deepEqual(await committed, persisted, "a troca já estava gravada quando o emissor falhou");
});

test("T-AV-07 (memória): aviso que falha não sobe nem desfaz a saída / não para a varredura", async () => {
  const exitInput = { tenantId: randomUUID(), processId: randomUUID(), exitId: randomUUID(), authorId: randomUUID() };
  await createExitSamePersonNotice({
    readAudience: async () => { throw new Error("fora do ar"); },
    notifications: async () => assert.fail("a audiência falha antes do serviço"),
  })(exitInput);

  const overdueInput = { tenantId: randomUUID(), processId: randomUUID(), presentationId: randomUUID(), dueAt: new Date("2026-12-20T00:00:00.000Z"), now: new Date("2026-12-25T00:00:00.000Z") };
  await createRepairOverdueNotice({
    readAudience: async () => { throw new Error("fora do ar"); },
    notifications: async () => assert.fail("a audiência falha antes do serviço"),
  })(overdueInput);
  // Chegou aqui sem lançar: a falha do aviso nunca sobe.
});