import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AuctionService } from "../src/modules/auction/auction.service.js";

const tenantId = randomUUID();
const processId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const actor = { tenantId, userId: randomUUID() };

test("T-F04a-SVC/eligibility: processo de outro pátio é recusado antes de consultar ou alterar o leilão", async () => {
  const calls: string[] = [];
  const process = { id: processId, tenantId, yardId: yardB, profileId: randomUUID(), status: "ACTIVE_CUSTODY" };
  const impound = { findProcessById: async () => { calls.push("process"); return process; } };
  const later = async () => { calls.push("later"); return undefined; };
  const notifications = async () => { calls.push("later"); return []; };
  const reader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
  const service = new AuctionService({} as never, impound as never, later as never, notifications as never, later as never, later as never, later as never, later as never, later as never, later as never, undefined, reader);
  await assert.rejects(service.markEligible(actor, processId), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 && (error as { reason?: string }).reason === "process_not_found");
  assert.deepEqual(calls, ["process"]);
});

test("T-F04a-SVC/eligibility sem leitor falha fechado antes de qualquer consulta", async () => {
  const calls: string[] = [];
  const spy = async () => { calls.push("called"); return undefined; };
  const service = new AuctionService({} as never, { findProcessById: spy } as never, spy as never, spy as never, spy as never, spy as never, spy as never, spy as never, spy as never, spy as never);
  await assert.rejects(service.markEligible(actor, processId), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable");
  assert.deepEqual(calls, []);
});

test("T-F04a-SVC/eligibility: pátio concedido alcança as verificações de negócio", async () => {
  const calls: string[] = [];
  const process = { id: processId, tenantId, yardId: yardA, profileId: randomUUID(), status: "ACTIVE_CUSTODY" };
  const impound = { findProcessById: async () => process };
  const later = async () => { calls.push("business"); return undefined; };
  const notifications = async () => { calls.push("business"); return []; };
  const reader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
  const service = new AuctionService({} as never, impound as never, later as never, notifications as never, later as never, later as never, later as never, later as never, later as never, later as never, undefined, reader);
  await assert.rejects(service.markEligible(actor, processId));
  assert.ok(calls.includes("business"));
});

test("T-F04a-SVC/eligibility: alcance só da autoridade do processo não vale como pátio", async () => {
  const calls: string[] = [];
  const profileId = randomUUID();
  const process = { id: processId, tenantId, yardId: yardB, profileId, status: "ACTIVE_CUSTODY" };
  const impound = { findProcessById: async () => { calls.push("process"); return process; } };
  const later = async () => { calls.push("later"); return undefined; };
  const notifications = async () => { calls.push("later"); return []; };
  const reader = { listByUserForTenant: async () => [{ scope_type: "AUTHORITY", jurisdiction_profile_id: profileId }] };
  const service = new AuctionService({} as never, impound as never, later as never, notifications as never, later as never, later as never, later as never, later as never, later as never, later as never, undefined, reader);
  await assert.rejects(service.markEligible(actor, processId), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 && (error as { reason?: string }).reason === "process_not_found");
  assert.deepEqual(calls, ["process"]);
});
