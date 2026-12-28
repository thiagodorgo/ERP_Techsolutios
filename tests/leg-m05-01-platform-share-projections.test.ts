import assert from "node:assert/strict";
import test from "node:test";

import {
  serializePlatformPayoutShareAudit,
  serializePlatformPayoutShareVersion,
} from "../src/modules/platform/platform-payout-share.service.js";

const updated = "2026-12-28T10:00:00.123Z";
const draft = {
  id: "rate-2",
  rate_percent: "0.000010",
  status: "DRAFT",
  version: 2,
  effective_from: null,
  contract_approved_at: null,
  updated_at: new Date(updated),
  tenant_id: "internal",
  approval_reference: "private",
  payment_account_ref: "private",
  reason: "original",
};
const approved = { ...draft, contract_approved_at: new Date(updated) };
const active = { ...approved, status: "ACTIVE", effective_from: new Date(updated) };

test("T-FATIA-PROJECOES versão pública inclui contract_approval_present e preserva decimal, datas e nulos", () => {
  const dto = serializePlatformPayoutShareVersion(draft);
  assert.deepEqual(Object.keys(dto).sort(), [
    "contract_approval_present", "contract_approved_at", "effective_from", "id",
    "rate_percent", "status", "updated_at", "version",
  ]);
  assert.deepEqual(dto, {
    id: "rate-2",
    rate_percent: "0.000010",
    status: "DRAFT",
    version: 2,
    effective_from: null,
    contract_approved_at: null,
    contract_approval_present: false,
    updated_at: updated,
  });
  const current = serializePlatformPayoutShareVersion(active);
  assert.equal(current.contract_approval_present, true);
  assert.equal(current.contract_approved_at, updated);
  assert.equal(current.effective_from, updated);
});

test("T-FATIA-PROJECOES auditoria usa o motivo de cada operação e sinaliza só a aprovação", () => {
  const snapshot = { rate_percent: "0.000010", status: "DRAFT", version: 2 };
  const create = serializePlatformPayoutShareAudit({
    action: "payout_share_rate.create", before: null, after: draft, reason: "criar",
  });
  const approve = serializePlatformPayoutShareAudit({
    action: "payout_share_rate.contract_approve", before: draft, after: approved, reason: "aprovar",
  });
  const activate = serializePlatformPayoutShareAudit({
    action: "payout_share_rate.activate", before: approved, after: active, reason: "ativar",
  });

  for (const metadata of [create, approve, activate]) {
    assert.deepEqual(Object.keys(metadata).sort(), ["after", "before", "outcome", "reason"]);
    const keys = metadata === approve
      ? ["contract_approval_present", "rate_percent", "status", "version"]
      : ["rate_percent", "status", "version"];
    if (metadata.before !== null) assert.deepEqual(Object.keys(metadata.before).sort(), keys);
    assert.deepEqual(Object.keys(metadata.after).sort(), keys);
  }
  assert.deepEqual(create, { before: null, after: snapshot, outcome: "success", reason: "criar" });
  assert.deepEqual(approve, {
    before: { ...snapshot, contract_approval_present: false },
    after: { ...snapshot, contract_approval_present: true },
    outcome: "success",
    reason: "aprovar",
  });
  assert.deepEqual(activate, {
    before: snapshot,
    after: { rate_percent: "0.000010", status: "ACTIVE", version: 2 },
    outcome: "success",
    reason: "ativar",
  });
});
