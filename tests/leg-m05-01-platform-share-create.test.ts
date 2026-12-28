import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import * as service from "../src/modules/platform/platform-payout-share.service.js";

const context = {
  tenantId: "c4b04486-b017-4f43-abbc-ffba3178f109",
  actorUserId: "8ad04a3b-55b5-4847-b1ad-ef6ecc64515d",
};
const body = {
  rate_percent: "12.340000",
  reason: "Condição comercial inicial",
  client_action_id: "versao-1",
};
const createdAt = new Date("2027-01-02T11:00:00.000Z");
const updatedAt = new Date("2027-01-03T12:00:00.000Z");
const draft = {
  id: "4fabc894-39d0-46f4-bd8e-5922bf161387",
  rate_percent: body.rate_percent,
  status: "DRAFT",
  version: 1,
  effective_from: null,
  contract_approved_at: null,
  updated_at: createdAt,
};
const original = {
  id: draft.id,
  rate_percent: "12.340000",
  status: "DRAFT",
  version: 1,
  effective_from: null,
  contract_approved_at: null,
  contract_approval_present: false,
  updated_at: createdAt.toISOString(),
};
const receipt = {
  request_fingerprint: createHash("sha256").update(JSON.stringify([
    "VERSION_CREATE", context.tenantId, body.rate_percent, body.reason, body.client_action_id,
  ])).digest("hex"),
  result_rate_id: draft.id,
  result_version: 1,
  result_http_status: 201,
  result_public_snapshot: original,
};

function memoryRepository(priorReceipt: typeof receipt | null) {
  const events: string[] = [];
  const writes: unknown[] = [];
  const tx: service.PlatformPayoutShareVersionCreateTransaction & { findVersion(id: string): Promise<unknown> } = {
    async findReceipt(actorUserId, clientActionId) {
      events.push("receipt");
      assert.equal(actorUserId, context.actorUserId);
      assert.equal(clientActionId, body.client_action_id);
      return priorReceipt;
    },
    async findVersion(id) {
      events.push("current version");
      assert.equal(id, draft.id);
      return { ...draft, status: "ACTIVE", effective_from: updatedAt, contract_approved_at: updatedAt, updated_at: updatedAt };
    },
    async findLatestVersionNumber() {
      events.push("latest version");
      return null;
    },
    async insertDraft(input) {
      writes.push(["version", input]);
      return draft;
    },
    async insertAudit(input) {
      writes.push(["audit", input]);
    },
    async insertReceipt(input) {
      writes.push(["receipt", input]);
    },
  };
  const repository: service.PlatformPayoutShareVersionCreateRepository = {
    async withVersionCreate(tenantId, work) {
      assert.equal(tenantId, context.tenantId);
      return work(tx);
    },
  };
  return { repository, events, writes };
}

test("T-Y3-F2-CREATE: replay devolve o DRAFT original após promoção, sem escrita", async () => {
  const { repository, events, writes } = memoryRepository(receipt);
  const result = await service.createPlatformPayoutShareVersion(repository, context, body);

  assert.deepEqual(result, { status: 201, data: original });
  assert.deepEqual(events, ["receipt"]);
  assert.deepEqual(writes, []);
});

test("T-Y3-F2-CREATE: percentual ou motivo divergente conflita sem escrita", async () => {
  for (const changed of [{ rate_percent: "12.350000" }, { reason: "Outro motivo" }]) {
    const { repository, events, writes } = memoryRepository(receipt);
    await assert.rejects(service.createPlatformPayoutShareVersion(repository, context, { ...body, ...changed }), {
      statusCode: 409,
      reason: "client_action_conflict",
    });
    assert.deepEqual(events, ["receipt"]);
    assert.deepEqual(writes, []);
  }
});

test("T-Y3-F2-CREATE: criação grava DRAFT, auditoria reduzida e recibo da resposta", async () => {
  const { repository, events, writes } = memoryRepository(null);
  const result = await service.createPlatformPayoutShareVersion(repository, context, body);

  assert.deepEqual(result, { status: 201, data: original });
  assert.deepEqual(events, ["receipt", "latest version"]);
  assert.deepEqual(writes, [
    ["version", { actorUserId: context.actorUserId, rate_percent: body.rate_percent, reason: body.reason, version: 1 }],
    ["audit", { actorUserId: context.actorUserId, rateId: draft.id, metadata: {
      before: null,
      after: { rate_percent: "12.340000", status: "DRAFT", version: 1 },
      outcome: "success",
      reason: body.reason,
    } }],
    ["receipt", { actorUserId: context.actorUserId, clientActionId: body.client_action_id, ...receipt }],
  ]);
});
