import test from "node:test";
import assert from "node:assert/strict";
import { buildNfseDaily } from "../src/modules/fiscal/nfse-read-daily.js";

const at = (value: string) => new Date(value);

test("14 dias civis de São Paulo atravessam mês e meia-noite, contando identidades", () => {
  const daily = buildNfseDaily(at("2026-03-02T02:30:00Z"), [
    { processId: "a", releasedAt: at("2026-03-01T02:59:59Z") },
    { processId: "b", releasedAt: at("2026-03-01T03:00:00Z") },
    { processId: "b", releasedAt: at("2026-03-01T03:00:00Z") },
    { processId: "future", releasedAt: at("2026-03-02T02:30:01Z") },
    { processId: "old", releasedAt: at("2026-02-16T02:59:59Z") },
  ], [
    { noteId: "n1", processId: "b", confirmedAt: at("2026-03-01T03:01:00Z") },
    { noteId: "n1", processId: "b", confirmedAt: at("2026-03-01T03:01:00Z") },
    { noteId: "n2", processId: "b", confirmedAt: at("2026-03-01T03:02:00Z") },
    { noteId: "future", processId: "b", confirmedAt: at("2026-03-02T02:30:01Z") },
  ]);
  assert.equal(daily.length, 14);
  assert.deepEqual(daily[0], { date: "2026-02-16", releases: 0, confirmed: 0 });
  assert.deepEqual(daily[12], { date: "2026-02-28", releases: 1, confirmed: 0 });
  assert.deepEqual(daily[13], { date: "2026-03-01", releases: 1, confirmed: 2 });
  assert.equal(daily.reduce((sum, day) => sum + day.releases, 0), 2);
  assert.equal(daily.reduce((sum, day) => sum + day.confirmed, 0), 2);
});

test("janela vazia preserva 14 dias, inclusive hoje", () => {
  const daily = buildNfseDaily(at("2026-01-01T03:00:00Z"), [], []);
  assert.equal(daily.length, 14);
  assert.deepEqual(daily[0], { date: "2025-12-19", releases: 0, confirmed: 0 });
  assert.deepEqual(daily[13], { date: "2026-01-01", releases: 0, confirmed: 0 });
  assert.ok(daily.every((day) => day.releases === 0 && day.confirmed === 0));
});

test("inclui evento exatamente em asOf e ignora replay com horário posterior", () => {
  const asOf = at("2026-03-01T15:00:00Z");
  const daily = buildNfseDaily(asOf, [
    { processId: "p", releasedAt: at("2026-03-01T15:00:00Z") },
    { processId: "p", releasedAt: at("2026-02-28T15:00:00Z") },
  ], [{ noteId: "n", confirmedAt: asOf }]);
  assert.deepEqual(daily[12], { date: "2026-02-28", releases: 1, confirmed: 0 });
  assert.deepEqual(daily[13], { date: "2026-03-01", releases: 0, confirmed: 1 });
});

test("uma confirmação depois de asOf não antecipa a contagem", () => {
  const daily = buildNfseDaily(at("2026-05-01T12:00:00Z"), [], [
    { noteId: "n", confirmedAt: at("2026-05-01T12:00:01Z") },
  ]);
  assert.equal(daily[13].confirmed, 0);
});
