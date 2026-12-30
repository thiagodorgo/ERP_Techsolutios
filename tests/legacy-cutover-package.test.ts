import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  CUTOVER_PACKAGE_VERSION,
  sealCutoverPackage,
  verifyCutoverPackage,
} from "../src/modules/legacy-import/cutover-package.js";

const identity = {
  organization_ref: "organization-approved",
  batch_ref: "batch-approved",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};

function rollbackProof(mode: "pre_open" | "post_open", scope: Partial<typeof identity>) {
  const payload = {
    ...scope,
    mode,
    status: "passed",
    started_at: "2027-01-02T03:00:00.000Z",
    finished_at: "2027-01-02T03:02:00.000Z",
    source_frozen: true,
    other_organizations_unchanged: true,
    captured_new_events: "0",
    replayed_new_events: "0",
    missing_events: "0",
    money_duplicates: "0",
    fiscal_duplicates: "0",
    business_data_loss: "0",
  };
  return {
    ...payload,
    integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  };
}

function proofs(scope: Partial<typeof identity> = identity) {
  const receipt = { ...scope, status: "passed" as const, integrity_sha256: "e".repeat(64) };
  return {
    acceptance_rehearsal: { ...receipt, execution_ref: "rehearsal-2" },
    comparison: { ...scope, consistent: true, differences: [] },
    restore: receipt,
    rollback_pre_open: rollbackProof("pre_open", scope),
    rollback_post_open: rollbackProof("post_open", scope),
    load: receipt,
    counts: receipt,
    approvals: receipt,
    final_manifest: { ...scope, integrity_sha256: identity.manifest_sha256 },
    window: { ...scope, window_ms: 5400000 },
  };
}

function validInput() {
  return {
    identity,
    ...proofs(),
  };
}

test("T-10D-01 · pacote fechado é imutável e qualquer divergência de hash bloqueia", () => {
  const sealed = sealCutoverPackage(validInput());
  assert.equal(sealed.schema_version, CUTOVER_PACKAGE_VERSION);
  assert.equal(sealed.status, "ready");
  assert.deepEqual(sealed.blocker_codes, []);
  assert.equal(sealed.sealed, true);
  assert.deepEqual(verifyCutoverPackage(sealed), { status: "ready" });
  assert.equal(sealCutoverPackage(validInput()).integrity_sha256, sealed.integrity_sha256);
  assert.equal(Object.isFrozen(sealed), true);
  assert.equal(Object.isFrozen(sealed.identity), true);
  assert.equal(Object.isFrozen(sealed.rollback), true);
  assert.deepEqual(verifyCutoverPackage({
    ...sealed,
    identity: { ...sealed.identity, snapshot_sha256: "9".repeat(64) },
  }), { status: "blocked" });
  assert.deepEqual(verifyCutoverPackage({ ...sealed, integrity_sha256: "0".repeat(64) }), { status: "blocked" });
});

test("T-10D-02 · pacote não contém autorização de produção antecipada", () => {
  const input = validInput();
  const sealed = sealCutoverPackage({
    ...input,
    acceptance_rehearsal: { ...input.acceptance_rehearsal, owner_order: true },
  });
  assert.equal(sealed.status, "blocked");
  assert.ok(sealed.blocker_codes.includes("production_authorization_forbidden"));
  assert.deepEqual(verifyCutoverPackage(sealed), { status: "blocked" });
});

test("prova reprovada bloqueia o pacote", () => {
  const input = validInput();
  assert.ok(sealCutoverPackage({
    ...input,
    rollback_post_open: { ...input.rollback_post_open, status: "failed" },
  }).blocker_codes.includes("rollback_post_open_invalid"));
  assert.ok(sealCutoverPackage({
    ...input,
    comparison: { ...input.comparison, consistent: false, differences: ["counts"] },
  }).blocker_codes.includes("comparison_invalid"));
});

test("T-10D-01 · a verificação do arquivo exige o escopo e o digest aprovados", async () => {
  const { verifyCutoverPackageForScope } = await import("../src/modules/legacy-import/cutover-package.js");
  const approved = sealCutoverPackage(validInput());
  const pin = { identity, integrity_sha256: approved.integrity_sha256 };
  assert.deepEqual(verifyCutoverPackageForScope(approved, pin), { status: "ready" });
  assert.deepEqual(verifyCutoverPackageForScope(approved, { ...pin, identity: { ...identity, organization_ref: "other" } }),
    { status: "blocked" });
  assert.deepEqual(verifyCutoverPackageForScope(approved, { ...pin, integrity_sha256: "9".repeat(64) }), { status: "blocked" });
  assert.deepEqual(verifyCutoverPackageForScope({ ...approved, schema_version: "cutover_package@1" }, pin), { status: "blocked" });
  assert.deepEqual(verifyCutoverPackageForScope(null, pin), { status: "blocked" });
});

const proofBlockers = {
  acceptance_rehearsal: "acceptance_rehearsal_invalid",
  comparison: "comparison_invalid",
  restore: "restore_proof_invalid",
  rollback_pre_open: "rollback_pre_open_invalid",
  rollback_post_open: "rollback_post_open_invalid",
  load: "load_proof_invalid",
  counts: "counts_proof_invalid",
  approvals: "approvals_proof_invalid",
  final_manifest: "final_manifest_invalid",
  window: "window_invalid",
} as const;

const otherIdentity = {
  organization_ref: "organization-other",
  batch_ref: "batch-other",
  snapshot_sha256: "9".repeat(64),
  manifest_sha256: "8".repeat(64),
  approved_head: "7".repeat(40),
  contract_version: "v3",
  transformer_version: "v4",
};

for (const [name, blocker] of Object.entries(proofBlockers)) {
  const proof = name as keyof typeof proofBlockers;
  test(`T-10D-01 · ${proof} de outro escopo bloqueia`, () => {
    for (const key of Object.keys(otherIdentity) as (keyof typeof identity)[]) {
      const replacement = proofs({ ...identity, [key]: otherIdentity[key] })[proof];
      const sealed = sealCutoverPackage({ ...validInput(), [proof]: replacement });
      assert.equal(sealed.status, "blocked", key);
      assert.deepEqual(sealed.blocker_codes, [blocker], key);
    }
  });

  test(`T-10D-01 · ${proof} sem identidade bloqueia`, () => {
    for (const key of Object.keys(identity) as (keyof typeof identity)[]) {
      const partial: Partial<typeof identity> = { ...identity };
      delete partial[key];
      const sealed = sealCutoverPackage({ ...validInput(), [proof]: proofs(partial)[proof] });
      assert.equal(sealed.status, "blocked", key);
      assert.deepEqual(sealed.blocker_codes, [blocker], key);
    }
  });

  test(`T-10D-01 · ${proof} ausente bloqueia`, () => {
    const sealed = sealCutoverPackage({ ...validInput(), [proof]: undefined });
    assert.equal(sealed.status, "blocked");
    assert.deepEqual(sealed.blocker_codes, [blocker]);
  });
}
