import assert from "node:assert/strict";
import test from "node:test";
import { AuctionService } from "../src/modules/auction/auction.service.js";

const processId = "c0000000-0000-4000-8000-000000000001";
const actor = { tenantId: "tenant" };
const complete = { round_number: 1, edict_reference: "EDITAL-1", classification: "CONSERVED", published_at: "2026-01-01", business_days: 15 };
function setup() {
  const writes: unknown[] = [];
  const repository = { registerEdictAtomic: async (input: unknown) => { writes.push(input); return { created: true }; } };
  const impound = { findProcessById: async () => ({ id: processId }) };
  // F04a: o edital passa pelo portão de pátio; quem age aqui tem a organização inteira (só preparação).
  const accessScopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null, team_id: null, jurisdiction_profile_id: null }] };
  const service = new AuctionService(repository as never, impound as never, ...Array(9).fill(undefined) as [never, never, never, never, never, never, never, never, never], accessScopes as never);
  return { service, writes };
}

test("T-72: edital exige publicação, prazo e classificação antes de gravar", async () => {
  const { service, writes } = setup();
  for (const field of ["published_at", "business_days", "classification"] as const) {
    const body = { ...complete, [field]: "" };
    await assert.rejects(service.registerEdict(actor, processId, body), (error: any) => error.statusCode === 422 && error.reason === "edict_incomplete" && error.message.includes(field));
  }
  await assert.rejects(service.registerEdict(actor, processId, { ...complete, business_days: 14 }), (error: any) => error.statusCode === 422 && error.reason === "edict_period_too_short");
  await assert.rejects(service.registerEdict(actor, processId, { ...complete, classification: 42 }), (error: any) => error.reason === "classification_invalid");
  for (const business_days of [0, -1]) {
    await assert.rejects(service.registerEdict(actor, processId, { ...complete, business_days }), (error: any) => error.reason === "edict_period_too_short");
  }
  await assert.rejects(service.registerEdict(actor, processId, { round_number: 1, edict_reference: "EDITAL-1" }), (error: any) => error.reason === "edict_incomplete" && ["classification", "published_at", "business_days"].every((field) => error.message.includes(field)));
  assert.equal(writes.length, 0);
  await service.registerEdict(actor, processId, complete);
  assert.equal(writes.length, 1);
});
