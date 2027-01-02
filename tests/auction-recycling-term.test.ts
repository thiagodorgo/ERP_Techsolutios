import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { env, envSchema } from "../src/config/env.js";
import { createMemoryAuctionService } from "../src/modules/auction/auction.service.js";
import { assertRecyclingTerm } from "../src/modules/auction/auction.recycling-term.js";

test("a condução interna não liga a reciclagem direta", async (t) => {
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const service = createMemoryAuctionService();
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  await assert.rejects(service.reclassifyUnrecoverable(actor, randomUUID(), {}), { reason: "direct_recycling_disabled" });
  await assert.rejects(service.reclassifyScrap(actor, randomUUID()), { reason: "direct_recycling_disabled" });
});

test("a chave própria de reciclagem nasce desligada e só aceita verdadeiro", () => {
  const parse = (value?: string) => envSchema.parse(value === undefined ? {} : { AUCTION_DIRECT_RECYCLING_ENABLED: value });
  for (const value of [undefined, "", "false", "0", "ture"]) {
    assert.equal(Reflect.get(parse(value), "AUCTION_DIRECT_RECYCLING_ENABLED"), false);
  }
  assert.equal(Reflect.get(parse("true"), "AUCTION_DIRECT_RECYCLING_ENABLED"), true);
});

test("§ 16 exige mais de um ano, data de entrada e notificação", () => {
  const enteredAt = new Date("2024-04-20T12:00:00Z");
  const act = { legalBasis: "OVER_ONE_YEAR" };
  const facts = { enteredAt, ownerNotified: true };
  const anniversary = new Date("2025-04-20T12:00:00Z");
  assert.throws(() => assertRecyclingTerm(facts, {}, anniversary), { reason: "recycling_basis_required" });
  assert.throws(() => assertRecyclingTerm({ ownerNotified: true }, act, anniversary), { reason: "recycling_entry_required" });
  assert.throws(() => assertRecyclingTerm({ ...facts, ownerNotified: false }, act, new Date(anniversary.getTime() + 1)), { reason: "recycling_owner_not_notified" });
  assert.throws(() => assertRecyclingTerm(facts, act, anniversary), { reason: "recycling_term_not_reached" });
  assert.throws(() => assertRecyclingTerm({ ...facts, ownerNotified: false }, act, anniversary), { reason: "recycling_term_not_reached" });
  assert.equal(assertRecyclingTerm(facts, act, new Date(anniversary.getTime() + 1)), "OVER_ONE_YEAR");
});

test("§ 18 exige 60 dias desde a entrada e ato da autoridade", () => {
  const ownerArAt = new Date("2025-05-01T13:00:00Z");
  const deadline = new Date(new Date("2025-04-01T13:00:00Z").getTime() + 60 * 86_400_000);
  const facts = { enteredAt: new Date("2025-04-01T13:00:00Z"), ownerNotified: true, ownerArAt };
  const act = { legalBasis: "UNRECOVERABLE", authorityReference: "Ato de destinação 12/2025" };
  assert.throws(() => assertRecyclingTerm(facts, act, new Date(deadline.getTime() - 1)), { reason: "recycling_term_not_reached" });
  assert.throws(() => assertRecyclingTerm({ ...facts, ownerArAt: null }, act, deadline), { reason: "recycling_owner_not_notified" });
  assert.throws(() => assertRecyclingTerm({ ...facts, ownerArAt: new Date("2025-03-01T00:00:00Z") }, act, deadline), { reason: "recycling_term_not_reached" });
  assert.throws(() => assertRecyclingTerm(facts, { legalBasis: "UNRECOVERABLE" }, deadline), { reason: "recycling_authority_missing" });
  assert.equal(assertRecyclingTerm(facts, act, deadline), "UNRECOVERABLE");
});

test("§ 18 sem AR usa a entrada só com outro aviso registrado sem chave jurídica", () => {
  const enteredAt = new Date("2025-04-01T13:00:00Z"), now = new Date("2025-06-01T13:00:00Z");
  const act = { legalBasis: "UNRECOVERABLE", authorityReference: "Ato de destinação de teste" };
  const facts = { enteredAt, ownerNotified: true, registeredNotice: true };
  assert.equal(assertRecyclingTerm(facts, act, now), "UNRECOVERABLE");
  assert.throws(() => assertRecyclingTerm({ ...facts, registeredNotice: false }, act, now), { reason: "recycling_owner_not_notified" });
  assert.throws(() => assertRecyclingTerm(facts, act, new Date(enteredAt.getTime() + 59 * 86_400_000)), { reason: "recycling_term_not_reached" });
});
