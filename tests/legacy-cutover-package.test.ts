import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  CUTOVER_PACKAGE_VERSION,
  sealCutoverPackage,
  verifyCutoverPackage,
  type CutoverPackageInput,
} from "../src/modules/legacy-import/cutover-package.js";
import { finalDryRun, rehearsalEvidence, sealReceipt } from "./helpers/cutover-package-evidence.js";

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

const evidence = (scope: Partial<typeof identity> = identity) =>
  rehearsalEvidence(scope, { technical: "rehearsal-1", acceptance: "rehearsal-2" });

function proofs(scope: Partial<typeof identity> = identity) {
  const receipt = (measured: string) => sealReceipt({ ...scope, status: "passed", measured });
  const { acceptance_rehearsal, measured_restore } = evidence(scope);
  return {
    acceptance_rehearsal,
    comparison: { ...scope, consistent: true, differences: [] },
    restore: measured_restore,
    rollback_pre_open: rollbackProof("pre_open", scope),
    rollback_post_open: rollbackProof("post_open", scope),
    load: receipt("load"),
    counts: receipt("counts"),
    approvals: receipt("approvals"),
    final_manifest: { ...scope, integrity_sha256: identity.manifest_sha256 },
    window: { ...scope, window_ms: 5400000 },
  };
}

/** Provas e medições completas; o ensaio seco final cita o conteúdo do pacote que conferiu. */
function validInput() {
  const input = { identity, ...proofs(), operational_evidence: evidence() };
  const { content_sha256 } = sealCutoverPackage(input);
  return { ...input, operational_evidence: { ...input.operational_evidence, final_dry_run: finalDryRun(identity, content_sha256) } };
}

/** Trocar uma prova muda o conteúdo, então o ensaio seco feito sobre o pacote anterior deixa de valer. */
function assertBlockedBy(input: CutoverPackageInput, blocker: string, message?: string) {
  const sealed = sealCutoverPackage(input);
  assert.equal(sealed.status, "blocked", message);
  assert.deepEqual(sealed.blocker_codes, [blocker, "operational_rehearsal_pending"].sort(), message);
  assert.ok(sealed.missing_evidence.includes("final_dry_run"), message);
}

test("T-10D-01 · pacote fechado é imutável e qualquer divergência de hash bloqueia", () => {
  const sealed = sealCutoverPackage(validInput());
  assert.equal(sealed.schema_version, CUTOVER_PACKAGE_VERSION);
  assert.equal(sealed.status, "ready");
  assert.deepEqual(sealed.blocker_codes, []);
  assert.deepEqual(sealed.missing_evidence, []);
  assert.equal(sealed.sealed, true);
  assert.deepEqual(verifyCutoverPackage(sealed), { status: "ready" });
  assert.equal(sealCutoverPackage(validInput()).integrity_sha256, sealed.integrity_sha256);
  assert.equal(Object.isFrozen(sealed), true);
  assert.equal(Object.isFrozen(sealed.identity), true);
  assert.equal(Object.isFrozen(sealed.rollback), true);
  assert.deepEqual(verifyCutoverPackage({
    ...sealed,
    identity: { ...sealed.identity!, snapshot_sha256: "9".repeat(64) },
  }), { status: "blocked" });
  assert.deepEqual(verifyCutoverPackage({ ...sealed, integrity_sha256: "0".repeat(64) }), { status: "blocked" });
  for (const key of Object.keys(sealed)) {
    assert.deepEqual(verifyCutoverPackage({ ...sealed, [key]: "f".repeat(64) }), { status: "blocked" }, key);
  }
});

test("T-10D-02 · pacote não contém autorização de produção antecipada", () => {
  const input = validInput();
  const sealed = sealCutoverPackage({
    ...input,
    acceptance_rehearsal: { ...input.acceptance_rehearsal, owner_order: true },
  });
  assert.equal(sealed.status, "blocked");
  assert.ok(sealed.blocker_codes.includes("production_authorization_forbidden"));
  assert.equal(verifyCutoverPackage(sealed).status, "blocked");
  const inEvidence = sealCutoverPackage({
    ...input,
    operational_evidence: {
      ...input.operational_evidence,
      measured_restore: { ...input.operational_evidence.measured_restore, owner_order: true },
    },
  });
  assert.ok(inEvidence.blocker_codes.includes("production_authorization_forbidden"));
});

test("T-10D-01 · a verificação do arquivo exige o escopo e o digest aprovados", async () => {
  const { verifyCutoverPackageForScope } = await import("../src/modules/legacy-import/cutover-package.js");
  const approved = sealCutoverPackage(validInput());
  const pin = { identity, integrity_sha256: approved.integrity_sha256 };
  assert.deepEqual(verifyCutoverPackageForScope(approved, pin), { status: "ready" });
  assert.deepEqual(verifyCutoverPackageForScope(approved, { ...pin, identity: { ...identity, organization_ref: "other" } }),
    { status: "blocked" });
  assert.deepEqual(verifyCutoverPackageForScope(approved, { ...pin, integrity_sha256: "9".repeat(64) }), { status: "blocked" });
  assert.deepEqual(verifyCutoverPackageForScope({ ...approved, schema_version: "cutover_package@2" }, pin), { status: "blocked" });
  assert.deepEqual(verifyCutoverPackageForScope(null, pin), { status: "blocked" });
  const { integrity_sha256: _previous, ...content } = approved;
  const previousVersion = sealReceipt({ ...content, schema_version: "cutover_package@2" });
  assert.deepEqual(verifyCutoverPackageForScope(previousVersion, { identity, integrity_sha256: previousVersion.integrity_sha256 }),
    { status: "blocked" }, "pacote selado pela regra anterior não vale, mesmo íntegro e aprovado");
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
      assertBlockedBy({ ...validInput(), [proof]: replacement }, blocker, key);
    }
  });

  test(`T-10D-01 · ${proof} sem identidade bloqueia`, () => {
    for (const key of Object.keys(identity) as (keyof typeof identity)[]) {
      const partial: Partial<typeof identity> = { ...identity };
      delete partial[key];
      assertBlockedBy({ ...validInput(), [proof]: proofs(partial)[proof] }, blocker, key);
    }
  });

  test(`T-10D-01 · ${proof} ausente bloqueia`, () => {
    assertBlockedBy({ ...validInput(), [proof]: undefined }, blocker);
  });
}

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

for (const [name, blocker] of [
  ["restore", "restore_proof_invalid"], ["load", "load_proof_invalid"],
  ["counts", "counts_proof_invalid"], ["approvals", "approvals_proof_invalid"],
] as const) {
  test(`T-10D-02 · ${name} com hash que não sai do próprio conteúdo bloqueia`, () => {
    const input = validInput();
    assertBlockedBy({ ...input, [name]: { ...input[name], integrity_sha256: "e".repeat(64) } }, blocker);
  });
}

type Evidence = ReturnType<typeof validInput>["operational_evidence"];
type EvidenceName = keyof Evidence;

/** Troca campos de uma medição e refecha o recibo, para a recusa vir da regra e não do digest. */
function withEvidence(name: EvidenceName, changes: Record<string, unknown>) {
  const input = validInput();
  const { integrity_sha256: _previous, ...content } = input.operational_evidence[name];
  const changed = sealReceipt({ ...content, ...changes });
  const linked = name === "acceptance_rehearsal" ? { acceptance_rehearsal: changed } : name === "measured_restore" ? { restore: changed } : {};
  const next = { ...input, ...linked, operational_evidence: { ...input.operational_evidence, [name]: changed } };
  if (name === "final_dry_run") return sealCutoverPackage(next);
  // O ensaio seco acompanha o conteúdo novo: só a medição alterada pode ser recusada.
  const { content_sha256 } = sealCutoverPackage(next);
  return sealCutoverPackage({ ...next, operational_evidence: { ...next.operational_evidence, final_dry_run: finalDryRun(identity, content_sha256) } });
}

const refusedMeasurements: readonly (readonly [string, EvidenceName, Record<string, unknown>, readonly EvidenceName[]])[] = [
  ["ensaio técnico reprovado", "technical_rehearsal", { status: "failed" }, ["technical_rehearsal", "acceptance_rehearsal", "final_dry_run"]],
  ["ensaio técnico sem restore medido", "technical_rehearsal", { restore_seconds: 0 }, ["technical_rehearsal", "acceptance_rehearsal", "final_dry_run"]],
  ["ensaio técnico de outro lote", "technical_rehearsal", { batch_ref: "batch-other" }, ["technical_rehearsal", "acceptance_rehearsal", "final_dry_run"]],
  ["ensaio técnico sem horário", "technical_rehearsal", { started_at: "ontem" }, ["technical_rehearsal", "acceptance_rehearsal", "final_dry_run"]],
  ["aceite sem volta medida", "acceptance_rehearsal", { post_open_seconds: 0 }, ["acceptance_rehearsal", "final_dry_run"]],
  ["aceite repetindo a execução técnica", "acceptance_rehearsal", { execution_ref: "rehearsal-1" }, ["acceptance_rehearsal", "final_dry_run"]],
  ["aceite declarado como técnico", "acceptance_rehearsal", { kind: "technical" }, ["acceptance_rehearsal", "final_dry_run"]],
  ["aceite anterior ao fim do técnico", "acceptance_rehearsal", { started_at: "2026-12-28T12:30:00.000Z" }, ["acceptance_rehearsal", "final_dry_run"]],
  ["restore sem bytes", "measured_restore", { backup_bytes: 0 }, ["measured_restore"]],
  ["restore de outro arquivo", "measured_restore", { restored_sha256: "2".repeat(64) }, ["measured_restore"]],
  ["restore sem hash da cópia", "measured_restore", { backup_sha256: "", restored_sha256: "" }, ["measured_restore"]],
  ["restore com contagem diferente", "measured_restore", { restored_counts: { tenants: 2, users: 4, rls_policies: 300, tables: 400 } }, ["measured_restore"]],
  ["restore sem contagens", "measured_restore", { expected_counts: {}, restored_counts: {} }, ["measured_restore"]],
  ["ensaio seco de outro pacote", "final_dry_run", { content_sha256: "9".repeat(64) }, ["final_dry_run"]],
  ["ensaio seco com efeito externo", "final_dry_run", { external_effects: 1 }, ["final_dry_run"]],
  ["ensaio seco anterior ao aceite", "final_dry_run", { started_at: "2026-12-29T12:30:00.000Z" }, ["final_dry_run"]],
  ["ensaio seco que termina antes de começar", "final_dry_run", { finished_at: "2026-12-30T11:00:00.000Z" }, ["final_dry_run"]],
];

for (const [title, name, changes, missing] of refusedMeasurements) {
  test(`T-10D-02 · ${title} bloqueia e o pacote diz o que falta`, () => {
    const sealed = withEvidence(name, changes);
    assert.equal(sealed.status, "blocked");
    assert.deepEqual(sealed.blocker_codes, ["operational_rehearsal_pending"]);
    assert.deepEqual(sealed.missing_evidence, missing);
    assert.deepEqual(verifyCutoverPackage(sealed),
      { status: "blocked", blocker_codes: ["operational_rehearsal_pending"], missing_evidence: missing });
  });
}

test("T-10D-02 · a medição tem de ser a mesma citada pela prova do pacote", () => {
  const input = validInput();
  for (const [proof, missing] of [
    ["acceptance_rehearsal", "acceptance_rehearsal"], ["restore", "measured_restore"],
  ] as const) {
    const { integrity_sha256: _previous, ...content } = input[proof];
    const sealed = sealCutoverPackage({ ...input, [proof]: sealReceipt({ ...content, note: "outra execução" }) });
    assert.ok(sealed.missing_evidence.includes(missing), proof);
    assert.deepEqual(sealed.blocker_codes, ["operational_rehearsal_pending"], proof);
  }
});

test("T-10D-02 · a prova de aceite que cita outra execução não aproveita a medição", () => {
  const input = validInput();
  const sealed = sealCutoverPackage({ ...input, acceptance_rehearsal: { ...input.acceptance_rehearsal, execution_ref: "rehearsal-3" } });
  assert.deepEqual(sealed.blocker_codes, ["operational_rehearsal_pending"]);
  assert.deepEqual(sealed.missing_evidence, ["acceptance_rehearsal", "final_dry_run"]);
});

test("T-10D-02 · a medição com digest adulterado não conta", () => {
  const input = validInput();
  for (const name of Object.keys(input.operational_evidence) as EvidenceName[]) {
    const changed = { ...input.operational_evidence[name], integrity_sha256: "e".repeat(64) };
    const sealed = sealCutoverPackage({ ...input, operational_evidence: { ...input.operational_evidence, [name]: changed } });
    assert.ok(sealed.missing_evidence.includes(name), name);
  }
});

test("T-10D-02 · pacote declarado pronto sem medição é recusado na conferência, mesmo com digest e aprovação coerentes", async () => {
  const { verifyCutoverPackageForScope } = await import("../src/modules/legacy-import/cutover-package.js");
  const { integrity_sha256: _previous, ...content } = sealCutoverPackage({ identity, ...proofs() });
  const forged = sealReceipt({ ...content, status: "ready" as const, blocker_codes: [], missing_evidence: [] });
  const everything = ["technical_rehearsal", "acceptance_rehearsal", "measured_restore", "final_dry_run"];
  assert.deepEqual(verifyCutoverPackageForScope(forged, { identity, integrity_sha256: forged.integrity_sha256 }),
    { status: "blocked", blocker_codes: [], missing_evidence: everything });
});
