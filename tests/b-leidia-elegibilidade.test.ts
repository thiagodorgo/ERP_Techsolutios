import assert from "node:assert/strict";
import test from "node:test";
import { auctionReadiness } from "../src/modules/auction/auction.eligibility.js";
import { auctionDateReasons } from "../src/modules/auction/auction-date-eligibility.js";
import { assertRecyclingTerm } from "../src/modules/auction/auction.recycling-term.js";
import { markAuctionReadinessError } from "../src/modules/auction/auction-readiness-error.js";
import { requireAuctionOn } from "../src/modules/auction/auction-daily-stop.js";

const DAY = 86_400_000;
const enteredAt = new Date("2027-01-01T12:00:00Z");
const day = (n: number) => new Date(enteredAt.getTime() + n * DAY);
const candidate = { enteredAt, ownerArAt: day(30), auctionEligibleDay: 60, restrictionAlerts: [] };

test("prazo conta da entrada com AR tardio", () => {
  for (const days of [59, 60]) {
    const result = auctionReadiness(candidate, { now: day(days) });
    assert.deepEqual(result, { reasons: days === 59 ? ["deadline_not_reached"] : [], eligible_from: day(60).toISOString() });
    assert.deepEqual(auctionDateReasons(candidate, day(days).toISOString().slice(0, 10), "UTC", day(0), false), result.reasons);
  }
  assert.deepEqual(auctionReadiness({ ...candidate, enteredAt: undefined }, { now: day(300) }).reasons, ["deadline_not_reached"]);
});

test("aviso sem AR conta da entrada sem chave", () => {
  for (const days of [59, 60]) {
    const row = { ...candidate, ownerArAt: undefined, registeredNotice: true };
    assert.deepEqual(auctionReadiness(row, { now: day(days) }), {
      reasons: days === 59 ? ["deadline_not_reached"] : [], eligible_from: day(60).toISOString(),
    });
  }
});

test("sem aviso nunca fica apto", () => {
  const row = { ...candidate, ownerArAt: undefined, registeredNotice: false };
  assert.deepEqual(auctionReadiness(row, { now: day(300) }).reasons, ["owner_notice_missing"]);
  assert.equal(markAuctionReadinessError("processo", ["notification_incomplete", "owner_notice_missing"]).reason, "owner_notice_missing");
});

test("perfil alonga e nunca encurta", () => {
  for (const [profile, threshold] of [[30, 60], [90, 90]]) {
    for (const days of [threshold - 1, threshold]) {
      assert.deepEqual(auctionReadiness({ ...candidate, auctionEligibleDay: profile }, { now: day(days) }), {
        reasons: days < threshold ? ["deadline_not_reached"] : [], eligible_from: day(threshold).toISOString(),
      });
    }
  }
});

test("reciclagem irrecuperavel conta da entrada", () => {
  const facts = { enteredAt, ownerArAt: day(30), ownerNotified: true };
  const act = { legalBasis: "UNRECOVERABLE", authorityReference: "Ato sintético" };
  assert.throws(() => assertRecyclingTerm(facts, act, day(59)), { reason: "recycling_term_not_reached" });
  assert.equal(assertRecyclingTerm(facts, act, day(60)), "UNRECOVERABLE");
  assert.throws(() => assertRecyclingTerm({ ...facts, ownerArAt: day(-1) }, act, day(60)), { reason: "recycling_term_not_reached" });
  assert.equal(assertRecyclingTerm({ ...facts, ownerArAt: undefined, registeredNotice: true }, act, day(60)), "UNRECOVERABLE");
  assert.throws(() => assertRecyclingTerm({ ...facts, ownerArAt: undefined }, act, day(60)), { reason: "recycling_owner_not_notified" });
});

test("venda ocorrida com e sem AR", () => {
  assert.deepEqual(auctionDateReasons({ ...candidate, ownerArAt: undefined }, day(10).toISOString().slice(0, 10), "UTC", day(100)), []);
  assert.deepEqual(auctionDateReasons(candidate, day(59).toISOString().slice(0, 10), "UTC", day(100)), ["deadline_not_reached"]);
  assert.deepEqual(auctionDateReasons(candidate, day(60).toISOString().slice(0, 10), "UTC", day(100)), []);
});

test("venda nova nao antecede a venda desfeita", async () => {
  const { randomUUID } = await import("node:crypto");
  const { seedEligibleProcess } = await import("./helpers/auction-eligible-memory.js");
  const { getMemoryAuctionRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
  const tenantId = randomUUID();
  const processId = await seedEligibleProcess(tenantId);
  const repository = getMemoryAuctionRepositoryForTests();
  for (const [roundNumber, outcome, auctionedOn, defaultedSaleRound] of [
    [1, "SOLD", "2027-03-08", undefined], [2, "NO_PAYMENT", undefined, 1],
    [3, "SOLD", "2027-03-10", undefined], [4, "NO_PAYMENT", undefined, 3],
    [5, "SOLD", "2027-03-12", undefined],
  ] as const) repository.seedAttemptForTests({ id: randomUUID(), tenantId, processId, roundNumber, outcome,
    auctionedOn, defaultedSaleRound, createdAt: day(100), updatedAt: day(100) });
  const actual = await repository.getSaleCalendar(tenantId, processId);
  assert.equal(actual.previousSaleOn, "2027-03-10");
  const calendar = { ...actual, timezone: "UTC", enteredAt };
  assert.throws(() => requireAuctionOn(calendar, "2027-03-09", true, day(100)), { statusCode: 422, reason: "auction_date_invalid" });
  for (const date of ["2027-03-10", "2027-03-11"]) assert.equal(requireAuctionOn(calendar, date, true, day(100)), date);
});
