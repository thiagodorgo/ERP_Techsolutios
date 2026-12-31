import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compareIntegralRehearsals, validateRollbackProof } from "../src/modules/legacy-import/cutover-gates.js";
import {
  sealCutoverPackage,
  verifyCutoverPackage,
  type CutoverPackage,
  type CutoverPackageInput,
} from "../src/modules/legacy-import/cutover-package.js";
import { sealReceipt } from "./helpers/cutover-package-evidence.js";

const readJson = (relativePath: string): any =>
  JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8"));

const essay1 = readJson("../docs/migracao-legado/ensaios/ensaio-1.public.json");
const essay2 = readJson("../docs/migracao-legado/ensaios/ensaio-2.public.json");
const comparison = readJson("../docs/migracao-legado/ensaios/comparacao.public.json");
const cutoverReady = readJson("../docs/migracao-legado/cutover-ready.public.json") as CutoverPackage;

// T-10C-01 — os dois ensaios partem do mesmo lote: snapshot, manifesto, head, versões e escopo.
test("T-10C-01: os dois ensaios referenciam o mesmo lote e as mesmas versões", () => {
  for (const key of [
    "organization_ref", "batch_ref", "snapshot_sha256", "manifest_sha256",
    "approved_head", "contract_version", "transformer_version",
  ]) {
    assert.equal(essay2[key], essay1[key], `ensaio diverge em ${key}`);
  }
});

// T-10C-02 — o segundo ensaio é o de aceite, distinto do técnico (não é re-promoção do primeiro).
test("T-10C-02: o segundo ensaio é o de aceite e tem referência própria", () => {
  assert.equal(essay1.kind, "technical");
  assert.equal(essay2.kind, "acceptance");
  assert.notEqual(essay2.execution_ref, essay1.execution_ref);
  assert.match(essay1.execution_ref, /^[a-zA-Z0-9_-]+$/);
  assert.match(essay2.execution_ref, /^[a-zA-Z0-9_-]+$/);
});

// T-10C-03 — a comparação integral não aponta divergência e o arquivo de comparação casa com os ensaios.
test("T-10C-03: a comparação dos dois ensaios é consistente", () => {
  const result = compareIntegralRehearsals(essay1, essay2);
  assert.equal(result.consistent, true);
  assert.deepEqual(result.differences, []);

  assert.equal(comparison.consistent, true);
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.first_ref, essay1.execution_ref);
  assert.equal(comparison.second_ref, essay2.execution_ref);
});

// T-10C-04 — cada ensaio prova o restore e as duas provas de volta atrás (pré e pós-abertura).
test("T-10C-04: restore e as duas provas de rollback passam nos dois ensaios", () => {
  for (const essay of [essay1, essay2]) {
    assert.equal(essay.restore.status, "passed");
    assert.equal(
      validateRollbackProof(essay.rollback_pre_open, "pre_open").status,
      "passed",
    );
    assert.equal(
      validateRollbackProof(essay.rollback_post_open, "post_open").status,
      "passed",
    );
    assert.equal(essay.external_effects, 0);
  }
});

// Os quatro recibos que a operação ainda não produziu aparecem com hash de preenchimento.
const publicScope = {
  organization_ref: essay2.organization_ref,
  batch_ref: essay2.batch_ref,
  snapshot_sha256: essay2.snapshot_sha256,
  manifest_sha256: essay2.manifest_sha256,
  approved_head: essay2.approved_head,
  contract_version: essay2.contract_version,
  transformer_version: essay2.transformer_version,
};
const placeholder = { ...publicScope, status: "passed", integrity_sha256: "e".repeat(64) };
const syntheticInput: CutoverPackageInput = {
  identity: publicScope,
  acceptance_rehearsal: { ...publicScope, execution_ref: essay2.execution_ref, integrity_sha256: essay2.integrity_sha256 },
  comparison: { ...publicScope, consistent: comparison.consistent, differences: comparison.differences },
  restore: placeholder,
  rollback_pre_open: essay2.rollback_pre_open,
  rollback_post_open: essay2.rollback_post_open,
  load: placeholder,
  counts: placeholder,
  approvals: placeholder,
  final_manifest: { ...publicScope, integrity_sha256: essay2.manifest_sha256 },
  window: { ...publicScope, window_ms: essay2.window_ms },
};
const everyMeasurement = ["technical_rehearsal", "acceptance_rehearsal", "measured_restore", "final_dry_run"];

// T-10D-01 — o pacote público é exatamente o que o selo produz a partir dos ensaios sintéticos: cita o ensaio
// de aceite, o manifesto e as duas provas de volta, e fica bloqueado.
test("T-10D-01: o pacote público é a saída do selo e referencia o ensaio de aceite e as provas de volta", () => {
  assert.deepEqual(cutoverReady, JSON.parse(JSON.stringify(sealCutoverPackage(syntheticInput))));
  assert.equal(cutoverReady.status, "blocked");
  assert.equal(cutoverReady.acceptance_rehearsal_sha256, essay2.integrity_sha256);
  assert.equal(cutoverReady.final_manifest_sha256, essay2.manifest_sha256);
  assert.equal(cutoverReady.rollback.pre_open, essay2.rollback_pre_open.integrity_sha256);
  assert.equal(cutoverReady.rollback.post_open, essay2.rollback_post_open.integrity_sha256);
  assert.equal(cutoverReady.window_ms, essay2.window_ms);
});

// T-10D-02 — hash sintético nunca vira "pronto": o selo recusa e diz o que falta.
test("T-10D-02: hashes sintéticos sem evidência operacional bloqueiam e o selo diz o que falta", () => {
  const sealed = sealCutoverPackage(syntheticInput);
  assert.equal(sealed.status, "blocked");
  assert.deepEqual(sealed.blocker_codes, [
    "approvals_proof_invalid", "counts_proof_invalid", "load_proof_invalid", "operational_rehearsal_pending", "restore_proof_invalid",
  ]);
  assert.deepEqual(sealed.missing_evidence, everyMeasurement);
  assert.deepEqual(verifyCutoverPackage(sealed),
    { status: "blocked", blocker_codes: sealed.blocker_codes, missing_evidence: everyMeasurement });
});

// Recibos com digest correto do próprio conteúdo provam integridade, não execução.
test("T-10D-02: provas íntegras sem as medições dos ensaios continuam bloqueadas", () => {
  const receipt = sealReceipt({ ...publicScope, status: "passed" });
  const intact = { ...syntheticInput, restore: receipt, load: receipt, counts: receipt, approvals: receipt };
  // Os próprios JSONs públicos dos ensaios também não servem de medição operacional.
  for (const operational_evidence of [undefined, {}, {
    technical_rehearsal: essay1, acceptance_rehearsal: essay2, measured_restore: placeholder, final_dry_run: placeholder,
  }]) {
    const sealed = sealCutoverPackage({ ...intact, operational_evidence });
    assert.equal(sealed.status, "blocked");
    assert.deepEqual(sealed.blocker_codes, ["operational_rehearsal_pending"]);
    assert.deepEqual(sealed.missing_evidence, everyMeasurement);
  }
});

test("T-10D-02: adulterar qualquer campo do pacote público quebra o selo", () => {
  assert.ok(verifyCutoverPackage(cutoverReady).missing_evidence, "íntegro, o pacote informa o que falta");
  for (const key of Object.keys(cutoverReady)) {
    assert.deepEqual(verifyCutoverPackage({ ...cutoverReady, [key]: "f".repeat(64) }), { status: "blocked" }, key);
  }
});
