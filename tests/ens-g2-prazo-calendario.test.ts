import assert from "node:assert/strict";
import test from "node:test";

import { queryToNotify, type ToNotifyCandidate, type ToNotifySnapshot, type ToNotifyWindow } from "../src/modules/impound/impound.notification-queue.js";
import { computeNotificationSchedule } from "../src/modules/impound/impound.notifications.js";

// C-54 (ensaio de 02/01): a fila contava blocos de 24 horas arredondados para cima, e dois prazos em dias seguidos saíam
// com o mesmo número. A conta passa a ser a do calendário de São Paulo; o prazo e a hora em que ele vence não mudam.
const DAY = 86_400_000;
const NOW = new Date("2027-01-02T13:39:00-03:00");
const entry = (plate: string, dueAt: string, days = 10): ToNotifyCandidate => ({
  processId: plate, plate, enteredAt: new Date(Date.parse(dueAt) - days * DAY), processStatus: "ACTIVE_CUSTODY",
  ownerNotifDays: days, noticeEdictDay: 0,
});
const page = { page: 1, pageSize: 100 } as const;
const snapshot = (...candidates: ToNotifyCandidate[]): ToNotifySnapshot => ({ candidates, notifications: [] });

test("C-54 · dias seguidos no calendário mostram números seguidos", () => {
  const { items } = queryToNotify(snapshot(entry("A", "2027-01-11T15:00:00-03:00"), entry("B", "2027-01-12T10:00:00-03:00")), page, NOW);
  assert.deepEqual(items.map((item) => [item.vehicle.plate, item.daysToDue]), [["A", 9], ["B", 10]]);
});

test("C-54 · o dia vira à meia-noite de São Paulo, e a hora do vencimento continua valendo", () => {
  const today = entry("A", "2027-01-02T15:00:00-03:00");
  const at = (now: string) => {
    const [item] = queryToNotify(snapshot(today), page, new Date(now)).items;
    return [item!.daysToDue, item!.overdue];
  };
  assert.deepEqual(at("2027-01-01T23:59:00-03:00"), [1, false]);
  assert.deepEqual(at("2027-01-02T00:01:00-03:00"), [0, false]);
  assert.deepEqual(at("2027-01-02T14:59:59-03:00"), [0, false]);
  assert.deepEqual(at("2027-01-02T15:00:00-03:00"), [0, true]);
  assert.deepEqual(at("2027-01-02T22:30:00-03:00"), [0, true]);
  assert.deepEqual(at("2027-01-03T00:01:00-03:00"), [-1, true]);
});

test("C-54 · nenhum prazo some nem entra em dois grupos, a cada hora de 30 dias", () => {
  const candidates = Array.from({ length: 31 * 24 }, (_, hour) =>
    entry(`P${hour}`, new Date(NOW.getTime() - DAY + hour * 3_600_000).toISOString(), 30));
  const all = queryToNotify(snapshot(...candidates), page, NOW);
  const { overdue, dueSoon, due8To14, due15To21, dueAfter21 } = all.counts;
  assert.equal(overdue + dueSoon + due8To14 + due15To21 + dueAfter21, candidates.length);
  const windows: readonly ToNotifyWindow[] = ["overdue", "due_soon", "due_8_14", "due_15_21", "due_after_21"];
  const seen: string[] = [];
  for (const window of windows) {
    for (let number = 1; ; number++) {
      const { items } = queryToNotify(snapshot(...candidates), { window, page: number, pageSize: 100 }, NOW);
      seen.push(...items.map((item) => item.vehicle.processId));
      if (items.length < 100) break;
    }
  }
  assert.equal(seen.length, candidates.length);
  assert.equal(new Set(seen).size, candidates.length);
});

test("C-54 · o prazo e o vencimento são os do motor, sem mudança", () => {
  const candidate = entry("A", "2027-01-11T15:00:00-03:00");
  const [mark] = computeNotificationSchedule(candidate.enteredAt, candidate);
  assert.equal(mark!.dueAt.toISOString(), "2027-01-11T18:00:00.000Z", "entrada mais 10 vezes 24 horas");
  for (const [offset, overdue] of [[-1, false], [0, true], [1, true]] as const) {
    const [item] = queryToNotify(snapshot(candidate), page, new Date(mark!.dueAt.getTime() + offset)).items;
    assert.equal(item!.dueAt.getTime(), mark!.dueAt.getTime());
    assert.equal(item!.overdue, overdue, `a ${offset} ms do prazo`);
  }
});
