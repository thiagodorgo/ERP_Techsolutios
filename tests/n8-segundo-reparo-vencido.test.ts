import assert from "node:assert/strict";
import test from "node:test";
import { createRepairOverdueNotice } from "../src/modules/impound/impound-exit.notifications.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { NotificationError } from "../src/modules/impound/impound.notifications.types.js";

const now = new Date("2026-12-20T12:00:00Z");
const rows = [
  { id: "one", processId: "process", dueAt: new Date("2026-12-01T00:00:00Z") },
  { id: "two", processId: "process", dueAt: new Date("2026-12-02T00:00:00Z") },
];
const conflict = () => new NotificationError(409, "NOTIFICATION_CONFLICT", "repair_presentation_notice_conflict", "mensagem variável");

function setup(error?: Error) {
  let linked: string | undefined;
  const notices = new Map<string, string>();
  const sendNotice = createRepairOverdueNotice({
    readAudience: async () => ({ plate: "TST1A23", recipientUserIds: ["user"], yardTimezone: "America/Sao_Paulo" }),
    notifications: async () => ({ createManyNotifications: async (items) => {
      for (const item of items) notices.set(item.idempotencyKey!, item.sourceId!);
      return [];
    } } as never),
  });
  const service = new PresentationService(
    { listOverdueCandidates: async () => rows } as never,
    { async markRepairPresentationOverdue(_tenant: string, _process: string, _due: Date, _now: Date, _actor: unknown, id: string) {
      if (error) throw error;
      if (!linked) { linked = id; return true; }
      if (linked !== id) throw conflict();
      return false;
    } } as never,
    undefined, undefined,
    sendNotice,
  );
  return { service, notices, get linked() { return linked; } };
}

test("duas obrigações preservam a primeira marca e dois avisos, inclusive na repetição", async () => {
  const scene = setup();
  assert.equal(await scene.service.markOverdueTenant("tenant", now), 1);
  assert.equal(scene.linked, "one");
  assert.deepEqual([...scene.notices.values()], ["one", "two"]);
  assert.equal(await scene.service.markOverdueTenant("tenant", now), 0);
  assert.equal(scene.linked, "one");
  assert.equal(scene.notices.size, 2);
});

test("erro diferente com mensagem igual ao motivo do conflito continua sendo falha", async () => {
  const error = new NotificationError(409, "NOTIFICATION_CONFLICT", "other", "repair_presentation_notice_conflict");
  await assert.rejects(setup(error).service.markOverdueTenant("tenant", now), error);
});

test("outro código com o motivo do conflito continua sendo falha", async () => {
  const error = new NotificationError(409, "OTHER", "repair_presentation_notice_conflict", "mensagem variável");
  await assert.rejects(setup(error).service.markOverdueTenant("tenant", now), error);
});

test("conflitos em todas as candidatas não tornam a varredura uma falha geral", async () => {
  const scene = setup(conflict());
  assert.equal(await scene.service.markOverdueTenant("tenant", now), 0);
});
