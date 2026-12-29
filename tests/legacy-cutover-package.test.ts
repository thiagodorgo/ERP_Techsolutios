import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  CUTOVER_PACKAGE_VERSION,
  sealCutoverPackage,
  verifyCutoverPackage,
  type CutoverPackage,
  type CutoverPackageInput,
} from "../src/modules/legacy-import/cutover-package.js";

const identity: CutoverPackageInput["identity"] = {
  batch_ref: "batch-approved",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};

function rollbackProof(mode: "pre_open" | "post_open"): Record<string, unknown> {
  const payload = {
    mode,
    status: "passed",
    snapshot_sha256: identity.snapshot_sha256,
    approved_head: identity.approved_head,
    contract_version: identity.contract_version,
    batch_ref: identity.batch_ref,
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

function validInput(): CutoverPackageInput {
  return {
    identity,
    acceptance_rehearsal: { execution_ref: "rehearsal-2", integrity_sha256: "d".repeat(64) },
    comparison: { consistent: true, differences: [] },
    restore: { status: "passed", integrity_sha256: "e".repeat(64) },
    rollback_pre_open: rollbackProof("pre_open"),
    rollback_post_open: rollbackProof("post_open"),
    final_manifest_sha256: "f".repeat(64),
    window_ms: 5400000,
  };
}

test("T-10D-01: pacote fechado é imutável e qualquer divergência de um único hash falha fechado", () => {
  const sealed = sealCutoverPackage(validInput());
  assert.equal(sealed.schema_version, CUTOVER_PACKAGE_VERSION);
  assert.equal(sealed.status, "ready");
  assert.deepEqual(sealed.blocker_codes, []);
  assert.equal(sealed.sealed, true);
  assert.deepEqual(verifyCutoverPackage(sealed), { status: "ready" });

  // Determinístico: fechar duas vezes produz o MESMO resumo criptográfico.
  assert.equal(sealCutoverPackage(validInput()).integrity_sha256, sealed.integrity_sha256);

  // Somente leitura depois de fechado.
  assert.equal(Object.isFrozen(sealed), true);
  assert.equal(Object.isFrozen(sealed.identity), true);
  assert.equal(Object.isFrozen(sealed.rollback), true);

  // Altera um único hash (formato ainda válido): a verificação derruba.
  const tampered = {
    ...sealed,
    identity: { ...sealed.identity, snapshot_sha256: "9".repeat(64) },
  } as CutoverPackage;
  assert.deepEqual(verifyCutoverPackage(tampered), { status: "blocked" });

  // Altera a própria assinatura: derruba.
  assert.deepEqual(verifyCutoverPackage({ ...sealed, integrity_sha256: "0".repeat(64) }), { status: "blocked" });
});

test("T-10D-02: pacote não contém autorização de produção antecipada", () => {
  const withAuthorization = {
    ...validInput(),
    acceptance_rehearsal: { execution_ref: "rehearsal-2", integrity_sha256: "d".repeat(64), owner_order: true },
  };
  const sealed = sealCutoverPackage(withAuthorization);
  assert.equal(sealed.status, "blocked");
  assert.ok(sealed.blocker_codes.includes("production_authorization_forbidden"));
  assert.deepEqual(verifyCutoverPackage(sealed), { status: "blocked" });
});

test("prova ausente ou divergente bloqueia o pacote", () => {
  const withoutPostOpen = { ...validInput(), rollback_post_open: { ...rollbackProof("post_open"), status: "failed" } };
  const sealed = sealCutoverPackage(withoutPostOpen);
  assert.equal(sealed.status, "blocked");
  assert.ok(sealed.blocker_codes.includes("rollback_post_open_invalid"));

  const comparisonDivergent = { ...validInput(), comparison: { consistent: false, differences: ["counts"] } };
  assert.ok(sealCutoverPackage(comparisonDivergent).blocker_codes.includes("comparison_invalid"));
});