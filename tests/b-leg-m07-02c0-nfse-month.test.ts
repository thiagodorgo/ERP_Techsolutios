import assert from "node:assert/strict";
import test from "node:test";
import { buildNfseMonthMetrics, type NfseMonthDocument } from "../src/modules/fiscal/nfse-read-month.js";

const doc = (createdAt: string, situation: NfseMonthDocument["situation"], confirmedAt: string | null = null): NfseMonthDocument => ({
  createdAt: new Date(createdAt), situation, confirmedAt: confirmedAt && new Date(confirmedAt),
});

test("compara períodos civis equivalentes e inclui fevereiro mais curto", () => {
  const documents = [
    doc("2026-03-01T03:00:00Z", "confirmed", "2026-03-02T03:00:00Z"),
    doc("2026-03-02T03:00:00Z", "rejected"),
    doc("2026-02-01T03:00:00Z", "confirmed", "2026-02-28T15:00:00Z"),
    doc("2026-01-01T03:00:00Z", "confirmed", "2026-02-28T23:00:00Z"),
  ];
  // 1 rejeitada / 2 criadas = 50%; 1 confirmada / 2 criadas = 50%; (1 - 2) / 2 = -50%.
  assert.deepEqual(buildNfseMonthMetrics(documents, new Date("2026-03-31T15:00:00Z")), {
    rejectedShareOfMonthPct: 50, monthConfirmedPct: 50, confirmedVsPreviousMonthPct: -50,
  });
});

test("não conta o restante do mês anterior e usa o dia local quando UTC já mudou de mês", () => {
  const documents = [
    doc("2026-03-01T03:00:00Z", "confirmed", "2026-03-10T12:00:00Z"),
    doc("2026-02-01T03:00:00Z", "confirmed", "2026-02-10T12:00:00Z"),
    doc("2026-02-01T03:00:00Z", "confirmed", "2026-02-11T12:00:00Z"),
  ];
  assert.equal(buildNfseMonthMetrics(documents, new Date("2026-03-10T20:00:00Z")).confirmedVsPreviousMonthPct, 0);
  const localFebruary = [doc("2026-03-01T02:30:00Z", "rejected")];
  assert.equal(buildNfseMonthMetrics(localFebruary, new Date("2026-03-01T02:59:00Z")).rejectedShareOfMonthPct, 100);
});

test("arredonda empates para cima e retorna nulo no denominador zero", () => {
  const documents = Array.from({ length: 200 }, (_, i) => doc("2026-03-01T03:00:00Z", i === 0 ? "rejected" : "processing"));
  assert.deepEqual(buildNfseMonthMetrics(documents, new Date("2026-03-10T12:00:00Z")), {
    rejectedShareOfMonthPct: 1, monthConfirmedPct: 0, confirmedVsPreviousMonthPct: null,
  });
  assert.deepEqual(buildNfseMonthMetrics([], new Date("2026-03-10T12:00:00Z")), {
    rejectedShareOfMonthPct: null, monthConfirmedPct: null, confirmedVsPreviousMonthPct: null,
  });
});

test("paridade com os totais da referência", () => {
  const documents: NfseMonthDocument[] = [];
  for (let i = 0; i < 176; i++) {
    const situation = i < 148 ? "confirmed" : i < 167 ? "to_issue" : i < 173 ? "processing" : i < 175 ? "rejected" : "unknown";
    documents.push(doc("2026-12-01T03:00:00Z", situation, i < 148 ? "2026-12-01T12:00:00Z" : null));
  }
  for (let i = 0; i < 132; i++) documents.push(doc("2026-11-01T03:00:00Z", "confirmed", "2026-11-01T12:00:00Z"));
  // 2/176 = 1%, 148/176 = 84%, (148-132)/132 = 12%.
  assert.deepEqual(buildNfseMonthMetrics(documents, new Date("2026-12-15T12:00:00Z")), {
    rejectedShareOfMonthPct: 1, monthConfirmedPct: 84, confirmedVsPreviousMonthPct: 12,
  });
});

test("variação negativa menor que meio por cento arredonda para zero positivo", () => {
  const documents: NfseMonthDocument[] = [];
  for (let i = 0; i < 201; i++) documents.push(doc("2026-02-01T03:00:00Z", "confirmed", "2026-02-01T12:00:00Z"));
  for (let i = 0; i < 200; i++) documents.push(doc("2026-03-01T03:00:00Z", "confirmed", "2026-03-01T12:00:00Z"));
  assert.equal(buildNfseMonthMetrics(documents, new Date("2026-03-10T12:00:00Z")).confirmedVsPreviousMonthPct, 0);
});