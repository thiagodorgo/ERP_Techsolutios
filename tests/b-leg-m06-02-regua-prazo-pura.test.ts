import assert from "node:assert/strict";
import test from "node:test";
import { auctionReadiness } from "../src/modules/auction/auction.eligibility.js";

const candidate = {
  enteredAt: new Date("2026-01-01T12:00:00Z"),
  ownerArAt: new Date("2026-01-02T12:00:00Z"),
  auctionEligibleDay: 10,
  restrictionAlerts: [],
};

const present = {
  now: new Date("2026-03-03T12:00:00Z"),
  fromEntryEnabled: false,
};

test("régua pura: o piso vence aos 60 dias do AR e o perfil pode alongar", () => {
  assert.deepEqual(auctionReadiness(candidate, {
    ...present,
    now: new Date("2026-03-02T12:00:00Z"),
  }), {
    reasons: ["deadline_not_reached"],
    eligible_from: "2026-03-03T12:00:00.000Z",
  });
  assert.deepEqual(auctionReadiness(candidate, present), {
    reasons: [],
    eligible_from: "2026-03-03T12:00:00.000Z",
  });
  assert.deepEqual(auctionReadiness({ ...candidate, auctionEligibleDay: 61 }, present), {
    reasons: ["deadline_not_reached"],
    eligible_from: "2026-03-04T12:00:00.000Z",
  });
});

test("régua pura: a entrada limita a contagem quando o AR é anterior", () => {
  assert.deepEqual(auctionReadiness({
    ...candidate,
    ownerArAt: new Date("2025-12-31T12:00:00Z"),
  }, { ...present, now: new Date("2026-03-02T11:59:59.999Z") }), {
    reasons: ["deadline_not_reached"],
    eligible_from: "2026-03-02T12:00:00.000Z",
  });
  assert.deepEqual(auctionReadiness({ ...candidate, enteredAt: null }, present), {
    reasons: ["deadline_not_reached"],
    eligible_from: undefined,
  });
});

test("régua pura: sem AR a entrada exige aviso registrado e chave ligada", () => {
  const withoutAr = { ...candidate, ownerArAt: undefined };
  const enabled = { ...present, fromEntryEnabled: true };
  assert.deepEqual(auctionReadiness(withoutAr, present), {
    reasons: ["owner_notice_missing"],
    eligible_from: undefined,
  });
  assert.deepEqual(auctionReadiness(withoutAr, enabled), {
    reasons: ["owner_notice_missing"],
    eligible_from: undefined,
  });
  const notified = { ...withoutAr, registeredNotice: true };
  assert.deepEqual(auctionReadiness(notified, present), {
    reasons: ["deadline_not_reached"],
    eligible_from: undefined,
  });
  assert.deepEqual(auctionReadiness(notified, enabled), {
    reasons: [],
    eligible_from: "2026-03-02T12:00:00.000Z",
  });
});

test("régua pura: data do evento usa a hora local e aptidão presente usa agora", () => {
  const candidateWithLateNotice = {
    ...candidate,
    ownerArAt: new Date("2026-01-02T00:30:00Z"),
  };
  const now = new Date("2026-03-01T00:30:00Z");
  const event = { ...present, now, timezone: "America/Sao_Paulo" };
  const eligible_from = "2026-03-03T00:30:00.000Z";
  assert.deepEqual(auctionReadiness(candidateWithLateNotice, { ...present, now }), {
    reasons: ["deadline_not_reached"],
    eligible_from,
  });
  assert.deepEqual(auctionReadiness(candidateWithLateNotice, { ...event, auctionOn: "2026-03-01" }), {
    reasons: ["deadline_not_reached"],
    eligible_from,
  });
  assert.deepEqual(auctionReadiness(candidateWithLateNotice, { ...event, auctionOn: "2026-03-02" }), {
    reasons: [],
    eligible_from,
  });
});

test("régua pura: acumula falta de aviso e restrições ativas, com financiamento e Renajud como alertas", () => {
  const alertOnly = [{ type: "FINANCING" }, { type: "RENAJUD" }];
  assert.deepEqual(auctionReadiness({ ...candidate, restrictionAlerts: alertOnly }, present), {
    reasons: [],
    eligible_from: "2026-03-03T12:00:00.000Z",
  });
  assert.deepEqual(auctionReadiness({
    ...candidate,
    ownerArAt: undefined,
    restrictionAlerts: [
      ...alertOnly,
      { type: "THEFT" },
      { type: "BLOCK" },
      { type: "JUDICIAL_CASE" },
      { type: "THEFT" },
    ],
  }, present), {
    reasons: ["owner_notice_missing", "theft_restriction", "block_restriction", "judicial_case_restriction"],
    eligible_from: undefined,
  });
});
