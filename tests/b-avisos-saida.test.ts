// B-SAIDA-SEM-AUTORIZACAO — 3ª entrega, avisos, sem banco. A obrigação nasce na saída para reparo e fecha na volta
// (memória); o aviso de mesma pessoa em `…/exits` e o de atraso do reparo são testados como fábricas, com audiência e
// coleção injetadas — a audiência real e a cadência semanal moram em b-avisos-saida-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createExitSamePersonNotice,
  createRepairOverdueNotice,
  overdueDays,
  overdueWeek,
} from "../src/modules/impound/impound-exit.notifications.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { getMemoryPresentationRepositoryForTests, resetPresentationRuntimeForTests } from "../src/modules/impound/impound.presentation.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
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

async function seedProcess(tenantId: string): Promise<string> {
  const now = new Date();
  const processId = randomUUID();
  const process: ImpoundProcess = {
    id: processId,
    tenantId,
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