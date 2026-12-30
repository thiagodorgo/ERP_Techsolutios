import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compareIntegralRehearsals, validateRollbackProof } from "../src/modules/legacy-import/cutover-gates.js";
import {
  sealCutoverPackage,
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

// T-10D-01 — o pacote selado referencia o segundo ensaio, o manifesto final e as duas provas M14-11;
// enquanto as duas execuções integrais, o restore medido e o dry-run final não existirem, ele é honestamente
// bloqueado com `operational_rehearsal_pending` (não "ready").
test("T-10D-01: o pacote referencia o ensaio de aceite e as provas, bloqueado até o ensaio integral", () => {
  assert.equal(cutoverReady.status, "blocked");
  assert.deepEqual(cutoverReady.blocker_codes, ["operational_rehearsal_pending"]);
  assert.equal(cutoverReady.acceptance_rehearsal_sha256, essay2.integrity_sha256);
  assert.equal(cutoverReady.final_manifest_sha256, essay2.manifest_sha256);
  assert.equal(cutoverReady.rollback.pre_open, essay2.rollback_pre_open.integrity_sha256);
  assert.equal(cutoverReady.rollback.post_open, essay2.rollback_post_open.integrity_sha256);
  assert.equal(cutoverReady.window_ms, essay2.window_ms);
});

// T-10D-02 — a maquinaria do selo: um pacote com todas as provas válidas sela `ready` e a adulteração
// de qualquer hash o derruba para `blocked`. A pré-abertura operacional nunca é autorizada pelo padrão de
// selo: ela exige as execuções reais e continua bloqueada (F10d, gate E10).
test("T-10D-02: a maquinaria do selo verifica íntegro e divergência de hash bloqueia", () => {
  const scope = {
    organization_ref: "organization-synthetic",
    batch_ref: "batch-synthetic",
    snapshot_sha256: "a".repeat(64),
    manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40),
    contract_version: "cutover_contract@1",
    transformer_version: "transformers@12",
  };
  const withScope = (extra: Record<string, unknown>) => ({ ...scope, ...extra });
  const sealed = sealCutoverPackage({
    identity: scope,
    acceptance_rehearsal: withScope({ execution_ref: essay2.execution_ref, integrity_sha256: essay2.integrity_sha256 }),
    comparison: withScope({ consistent: true, differences: [] }),
    restore: withScope({ status: "passed", integrity_sha256: "e".repeat(64) }),
    rollback_pre_open: essay2.rollback_pre_open,
    rollback_post_open: essay2.rollback_post_open,
    load: withScope({ status: "passed", integrity_sha256: "e".repeat(64) }),
    counts: withScope({ status: "passed", integrity_sha256: "e".repeat(64) }),
    approvals: withScope({ status: "passed", integrity_sha256: "e".repeat(64) }),
    final_manifest: withScope({ integrity_sha256: scope.manifest_sha256 }),
    window: withScope({ window_ms: essay2.window_ms }),
  });
  assert.equal(sealed.status, "ready");
  assert.deepEqual(sealed.blocker_codes, []);
  assert.equal(verifyCutoverPackage(sealed).status, "ready");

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
    const tampered = floatAll(sealed);
    target.mutate(tampered);
    assert.equal(
      verifyCutoverPackage(tampered as CutoverPackage).status,
      "blocked",
      `pacote deveria bloquear após adulterar ${target.name}`,
    );
  }
});