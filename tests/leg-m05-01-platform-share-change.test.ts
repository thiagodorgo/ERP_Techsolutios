import assert from "node:assert/strict";
import test from "node:test";

import * as service from "../src/modules/platform/platform-payout-share.service.js";

const context = {
  tenantId: "337b34fb-39b6-471d-ab2e-a053a5e42eee",
  actorUserId: "54df0c48-67f8-43e1-8cf9-1d97e68a66e2",
};
const rateId = "a1cb5ef6-fd7e-4ad7-acc2-281caad23663";
const approval = { approval_reference: "referência do contrato", reason: "Aprovar", client_action_id: "ação" };
const activation = { reason: "Ativar", client_action_id: "ação" };

function fixture(rate = "2.500000") {
  const receipts = new Map<string, Awaited<ReturnType<service.PlatformPayoutShareVersionChangeTransaction["findReceipt"]>>>();
  const audits: unknown[] = [];
  let row = {
    id: rateId,
    rate_percent: rate,
    status: "DRAFT",
    version: 2,
    contract_approved_at: null as Date | null,
    effective_from: null as Date | null,
    updated_at: new Date("2027-01-02T10:00:00.000Z"),
  };
  let changes = 0;
  const repository: service.PlatformPayoutShareVersionChangeRepository = {
    async withVersionChange(tenantId, action, work) {
      assert.equal(tenantId, context.tenantId);
      return work({
        async findReceipt(actor, key) {
          assert.equal(actor, context.actorUserId);
          return receipts.get(JSON.stringify([action, key])) ?? null;
        },
        async findVersion(id) {
          return id === rateId ? row : null;
        },
        async approveDraft({ actorUserId, id, at }) {
          assert.equal(actorUserId, context.actorUserId);
          assert.equal(id, rateId);
          changes++;
          row = { ...row, contract_approved_at: at, updated_at: at };
          return row;
        },
        async activateDraft({ actorUserId, id, at, reason }) {
          assert.equal(actorUserId, context.actorUserId);
          assert.equal(id, rateId);
          assert.equal(reason, activation.reason);
          changes++;
          row = { ...row, status: "ACTIVE", effective_from: at, updated_at: at };
          return row;
        },
        async insertAudit(audit) {
          audits.push(audit);
        },
        async insertReceipt({ clientActionId, ...receipt }) {
          receipts.set(JSON.stringify([action, clientActionId]), receipt);
        },
      });
    },
  };
  return { repository, audits, receipts, changeCount: () => changes };
}

test("T-18R / T-12D: aprovação e ativação guardam projeções distintas e reapresentam o ato original", async () => {
  const { repository, audits, receipts, changeCount } = fixture();
  const approved = await service.approvePlatformPayoutShareContract(repository, context, rateId, approval);
  const active = await service.activatePlatformPayoutShareVersion(repository, context, rateId, activation);
  assert.equal(approved.status, 200);
  assert.equal(active.status, 200);
  assert.equal(approved.data.status, "DRAFT");
  assert.equal(approved.data.contract_approval_present, true);
  assert.equal(approved.data.effective_from, null);
  assert.equal(active.data.status, "ACTIVE");
  assert.equal(active.data.contract_approved_at, approved.data.contract_approved_at);
  assert.equal(active.data.effective_from, active.data.updated_at);

  assert.deepEqual(await service.approvePlatformPayoutShareContract(repository, context, rateId, approval), approved);
  assert.deepEqual(await service.activatePlatformPayoutShareVersion(repository, context, rateId, activation), active);
  await assert.rejects(
    service.approvePlatformPayoutShareContract(repository, context, rateId, { ...approval, approval_reference: "outro contrato" }),
    { statusCode: 409, reason: "client_action_conflict" },
  );
  await assert.rejects(
    service.activatePlatformPayoutShareVersion(repository, context, rateId, { ...activation, reason: "Outro motivo" }),
    { statusCode: 409, reason: "client_action_conflict" },
  );
  await assert.rejects(
    service.approvePlatformPayoutShareContract(repository, context, rateId, { ...approval, client_action_id: "outra aprovação" }),
    { statusCode: 422, reason: "not_draft" },
  );
  await assert.rejects(
    service.activatePlatformPayoutShareVersion(repository, context, rateId, { ...activation, client_action_id: "outra ativação" }),
    { statusCode: 422, reason: "not_draft" },
  );

  const draft = { rate_percent: "2.500000", version: 2, status: "DRAFT" };
  assert.deepEqual(audits, [
    {
      actorUserId: context.actorUserId, rateId, action: "payout_share_rate.contract_approve",
      metadata: {
        before: { ...draft, contract_approval_present: false },
        after: { ...draft, contract_approval_present: true },
        reason: approval.reason, outcome: "success",
      },
    },
    {
      actorUserId: context.actorUserId, rateId, action: "payout_share_rate.activate",
      metadata: { before: draft, after: { ...draft, status: "ACTIVE" }, reason: activation.reason, outcome: "success" },
    },
  ]);
  assert.equal(receipts.size, 2);
  assert.equal(changeCount(), 2);
});

test("T-09: ativação sem contrato só aceita taxa zero e recusa sem efeito", async () => {
  const nonzero = fixture();
  await assert.rejects(
    service.activatePlatformPayoutShareVersion(nonzero.repository, context, rateId, activation),
    { statusCode: 422, reason: "contract_approval_required" },
  );
  assert.deepEqual(nonzero.audits, []);
  assert.equal(nonzero.receipts.size, 0);
  assert.equal(nonzero.changeCount(), 0);

  const zero = fixture("0.000000");
  const result = await service.activatePlatformPayoutShareVersion(zero.repository, context, rateId, activation);
  assert.equal(result.data.status, "ACTIVE");
  assert.equal(result.data.rate_percent, "0.000000");
  assert.equal(result.data.contract_approval_present, false);
  assert.equal(zero.changeCount(), 1);
});



test("versão ausente tem a mesma recusa nas duas operações e não grava", async () => {
  const { repository, audits, receipts, changeCount } = fixture();
  const absent = "2288e2c8-70b1-43b8-ae06-f2dfdc6a2fb6";
  await assert.rejects(service.approvePlatformPayoutShareContract(repository, context, absent, approval), {
    statusCode: 404, reason: "rate_not_found",
  });
  await assert.rejects(service.activatePlatformPayoutShareVersion(repository, context, absent, activation), {
    statusCode: 404, reason: "rate_not_found",
  });
  assert.deepEqual(audits, []);
  assert.equal(receipts.size, 0);
  assert.equal(changeCount(), 0);
});
