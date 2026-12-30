import assert from "node:assert/strict";
import { test } from "node:test";

const identity = {
  organization_ref: "synthetic_org", batch_ref: "synthetic_batch", snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64), approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const integrity_sha256 = "d".repeat(64);
const pin = { identity, integrity_sha256 };
const now = new Date("2027-01-01T10:00:00.000Z");
const audited = {
  identity, package_integrity_sha256: integrity_sha256, valid_until_utc: "2027-01-01T11:00:00.000Z",
  used_at: null, unanimous_joint: true, owner_order: true,
};

test("T-10B-12 · recusa recibo vencido, reutilizado, sem vínculo ou de outro objeto", async () => {
  const { checkCutoverAuthorization } = await import("../src/modules/legacy-import/cutover-package.js");
  assert.deepEqual(checkCutoverAuthorization(audited, pin, now), { status: "checked", opening: "blocked", blockers: [] });
  for (const [candidate, reason] of [
    [{ ...audited, valid_until_utc: now.toISOString() }, "authorization_expired"],
    [{ ...audited, used_at: now.toISOString() }, "authorization_already_used"],
    [{ ...audited, used_at: undefined }, "authorization_already_used"],
    [{ ...audited, package_integrity_sha256: "e".repeat(64) }, "authorization_package_mismatch"],
    [{ ...audited, identity: { ...identity, approved_head: "9".repeat(40) } }, "authorization_scope_mismatch"],
    [{ ...audited, identity: { ...identity, snapshot_sha256: "9".repeat(64) } }, "authorization_scope_mismatch"],
    [{ ...audited, identity: { ...identity, organization_ref: undefined } }, "authorization_scope_mismatch"],
  ] as const) {
    const result = checkCutoverAuthorization(candidate, pin, now);
    assert.equal(result.status, "blocked", reason);
    assert.equal(result.opening, "blocked");
    assert.deepEqual(result.blockers, [reason]);
  }
});

test("T-10B-13 · exige tanto voto unânime quanto ordem expressa no mesmo recibo", async () => {
  const { checkCutoverAuthorization } = await import("../src/modules/legacy-import/cutover-package.js");
  assert.deepEqual(checkCutoverAuthorization({ ...audited, owner_order: false }, pin, now).blockers, ["owner_order_missing"]);
  assert.deepEqual(checkCutoverAuthorization({ ...audited, unanimous_joint: false }, pin, now).blockers, ["unanimous_joint_missing"]);
  assert.equal(checkCutoverAuthorization({ ...audited, unanimous_joint: true, owner_order: true }, pin, now).opening, "blocked");
});
