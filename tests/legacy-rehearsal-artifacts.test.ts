import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compareIntegralRehearsals, validateRollbackProof } from "../src/modules/legacy-import/cutover-gates.js";
import {
  verifyCutoverPackage,
  type CutoverPackage,
} from "../src/modules/legacy-import/cutover-package.js";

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

// T-10D-01 — o pacote selado referencia o segundo ensaio, o manifesto final e as duas provas M14-11.
test("T-10D-01: o pacote referencia o ensaio de aceite, o manifesto e as duas provas de volta", () => {
  assert.equal(cutoverReady.status, "ready");
  assert.deepEqual(cutoverReady.blocker_codes, []);
  assert.equal(cutoverReady.acceptance_rehearsal_sha256, essay2.integrity_sha256);
  assert.equal(cutoverReady.final_manifest_sha256, essay2.manifest_sha256);
  assert.equal(cutoverReady.rollback.pre_open, essay2.rollback_pre_open.integrity_sha256);
  assert.equal(cutoverReady.rollback.post_open, essay2.rollback_post_open.integrity_sha256);
  assert.equal(cutoverReady.window_ms, essay2.window_ms);
});

// T-10D-02 — o pacote selado verifica, e a adulteração de qualquer hash bloqueia a abertura.
test("T-10D-02: o pacote verifica íntegro e divergência de hash bloqueia", () => {
  assert.equal(verifyCutoverPackage(cutoverReady).status, "ready");

  // Reconstitui uma cópia mutável (o artefato em disco é só leitura para o teste).
  const floatAll = (value: unknown): any =>
    Array.isArray(value) ? value.map(floatAll)
      : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, floatAll(v)]))
        : value;

  const tamperTargets: Array<{ name: string; mutate: (pkg: any) => void }> = [
    { name: "integrity_sha256", mutate: (pkg) => { pkg.integrity_sha256 = "f".repeat(64); } },
    { name: "scope_sha256", mutate: (pkg) => { pkg.scope_sha256 = "f".repeat(64); } },
    { name: "acceptance_rehearsal_sha256", mutate: (pkg) => { pkg.acceptance_rehearsal_sha256 = "f".repeat(64); } },
    { name: "restore_sha256", mutate: (pkg) => { pkg.restore_sha256 = "f".repeat(64); } },
    { name: "load_sha256", mutate: (pkg) => { pkg.load_sha256 = "f".repeat(64); } },
    { name: "counts_sha256", mutate: (pkg) => { pkg.counts_sha256 = "f".repeat(64); } },
    { name: "approvals_sha256", mutate: (pkg) => { pkg.approvals_sha256 = "f".repeat(64); } },
    { name: "final_manifest_sha256", mutate: (pkg) => { pkg.final_manifest_sha256 = "f".repeat(64); } },
    { name: "rollback.pre_open", mutate: (pkg) => { pkg.rollback = { ...pkg.rollback, pre_open: "f".repeat(64) }; } },
    { name: "rollback.post_open", mutate: (pkg) => { pkg.rollback = { ...pkg.rollback, post_open: "f".repeat(64) }; } },
    { name: "comparison.consistent", mutate: (pkg) => { pkg.comparison = { ...pkg.comparison, consistent: false }; } },
  ];

  for (const target of tamperTargets) {
    const tampered = floatAll(cutoverReady);
    target.mutate(tampered);
    assert.equal(
      verifyCutoverPackage(tampered as CutoverPackage).status,
      "blocked",
      `pacote deveria bloquear após adulterar ${target.name}`,
    );
  }
});