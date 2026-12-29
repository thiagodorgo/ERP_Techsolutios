import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { computeCutoverWindow } from "../src/modules/legacy-import/cutover-gates.js";

test("T-X7-MAPA: o inventário da virada identifica as entradas e os escritores iniciais", async () => {
  const root = new URL("../", import.meta.url);
  const runbook = await readFile(new URL("docs/migracao-legado/roteiro-corte.md", root), "utf8");
  const rows = runbook.split(/\r?\n/).filter((line) => line.startsWith("| `"));
  const writers = [
    ["/impound-processes/:processId/charges/settle", "charging/charge.routes.ts", "charging/charge-prisma.repository.ts"],
    ["/impound-processes/:processId/settlement-receipt/:id/reverse", "charging/charge.routes.ts", "charging/charge.settlement-reversal.ts"],
    ["/legacy-import/run", "legacy-import/legacy-import-run.routes.ts", "legacy-import/import-batch.runner.ts"],
    ["/impound-processes/:processId/online-payment", "impound-payments/impound-payment.routes.ts", "impound-payments/impound-payment-prisma.repository.ts"],
    ["runPatioChargeDispatch", "impound-payments/patio-charge.dispatch.ts", "impound-payments/patio-charge.dispatch.ts"],
    ["applyOnlinePayment", "impound-payments/impound-payment.online-apply.ts", "impound-payments/impound-payment.online-apply.ts"],
    ["/impound-processes/:processId/release/consume", "release/release.routes.ts", "release/release-prisma.repository.ts"],
    ["/impound-processes/:processId/charges/:chargeId/nfse", "fiscal/fiscal.routes.ts", "fiscal/fiscal-document-prisma.repository.ts"],
    ["createNationalNfseDispatchJobHandler", "fiscal/national-nfse-dispatch.job.ts", "fiscal/national-nfse-dispatch.job.ts"],
    ["createChargingAccrueDailyJobHandler", "charging/charge.jobs.ts", "charging/charge.jobs.ts"],
  ] as const;

  for (const [entry, source, writer] of writers) {
    const entrySource = await readFile(new URL(`src/modules/${source}`, root), "utf8");
    assert.ok(entrySource.includes(entry), `Entrada precisa ser reconferida no código: ${entry}`);
    const row = rows.find((line) => line.startsWith(`| \`${entry}\``));
    assert.ok(row?.includes(`(../../src/modules/${writer})`), `Entrada sem escritor no inventário: ${entry}`);
  }
});

test("T-10A-05: a janela usa a maior duração medida, margem de 1,5 e testes e aceite", () => {
  assert.equal(computeCutoverWindow([100, 201, 75], 40), 342);
  assert.equal(computeCutoverWindow([3, 2], 0), 5);
  assert.equal(computeCutoverWindow([0], 8), 8);
});

test("T-10A-05: a janela rejeita durações ausentes, inválidas ou inexatas", () => {
  assert.throws(() => computeCutoverWindow([], 0));
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => computeCutoverWindow([1, invalid], 0));
    assert.throws(() => computeCutoverWindow([1], invalid));
  }
  assert.throws(() => computeCutoverWindow([1], Number.MAX_SAFE_INTEGER));
});

test("T-10A-04: compara snapshot, contagens, totais e rejeições dos ensaios", async () => {
  const { compareIntegralRehearsals } = await import("../src/modules/legacy-import/cutover-gates.js");
  const sample = { snapshot_sha256: "a".repeat(64), contract_version: "1", transformer_version: "v1", counts: { source: "10" }, totals: { cents: "12" }, rejections: { invalid: "2" } };
  assert.deepEqual(compareIntegralRehearsals(sample, sample), { consistent: true, differences: [] });
  const result = compareIntegralRehearsals(sample, { ...sample, snapshot_sha256: "b".repeat(64), counts: { source: "11" }, totals: { cents: "13" }, rejections: { invalid: "3" } });
  assert.equal(result.consistent, false);
  assert.deepEqual(result.differences, ["snapshot_sha256", "counts", "totals", "rejections"]);
});

test("T-10A-04: comparação ignora ordem das chaves e rejeita ausência de dados", async () => {
  const { compareIntegralRehearsals } = await import("../src/modules/legacy-import/cutover-gates.js");
  const first = { snapshot_sha256: "a".repeat(64), contract_version: "1", transformer_version: "v1", counts: { a: "1", b: "2" }, totals: { cents: "0" }, rejections: {} };
  const second = { ...first, counts: { b: "2", a: "1" } };
  assert.equal(compareIntegralRehearsals(first, second).consistent, true);
  assert.equal(compareIntegralRehearsals(first, {}).consistent, false);
});

test("T-10A-12: evidência pública rejeita campos privados mesmo aninhados", async () => {
  const { sanitizeCutoverEvidence } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(typeof sanitizeCutoverEvidence, "function");
  for (const key of ["tenant_id", "TENANT_ID", "token", "path", "bucket", "storage_key", "base64"]) {
    assert.throws(() => sanitizeCutoverEvidence({ counts: { [key]: "sensitive" } }), { message: "legacy_cutover_forbidden_public_key" });
  }
});

test("T-10A-13: evidência pública conserva somente os agregados permitidos", async () => {
  const { sanitizeCutoverEvidence } = await import("../src/modules/legacy-import/cutover-gates.js");
  const evidence = { snapshot_sha256: "a".repeat(64), source_count: "100", target_count: "95", held_count: "5", structure_only_count: "0", status: "blocked" };
  assert.deepEqual(sanitizeCutoverEvidence(evidence), evidence);
  const measurements = { ...evidence, manifest_sha256: "b".repeat(64), media_bytes: "42", peak_disk_bytes: "200", throughput_per_second: "17", phase_durations_ms: [100, 101], rejections: { MISSING_MEDIA: "2" } };
  assert.deepEqual(sanitizeCutoverEvidence(measurements), measurements);
  assert.throws(() => sanitizeCutoverEvidence({ ...measurements, rejections: { UNRECOGNIZED: "1" } }));
  assert.throws(() => sanitizeCutoverEvidence({ ...measurements, phase_durations_ms: [100, Number.POSITIVE_INFINITY] }));
  assert.throws(() => sanitizeCutoverEvidence({ ...evidence, unexpected: "private" }));
});

test("T-10A-04: versão e transformador dos dois ensaios devem coincidir", async () => {
  const { compareIntegralRehearsals } = await import("../src/modules/legacy-import/cutover-gates.js");
  const sample = { snapshot_sha256: "a".repeat(64), contract_version: "1", transformer_version: "v1", counts: { source: "1" }, totals: { cents: "0" }, rejections: {} };
  assert.equal(compareIntegralRehearsals(sample, { ...sample, transformer_version: "v2" }).consistent, false);
  assert.equal(compareIntegralRehearsals(sample, { ...sample, contract_version: "2" }).consistent, false);
});


test("T-10A-01: prontidão ausente ou incompleta bloqueia", async () => {
  const { validateCutoverReadiness } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(typeof validateCutoverReadiness, "function");
  assert.equal(validateCutoverReadiness({}).status, "blocked");
  assert.equal(validateCutoverReadiness(null).status, "blocked");
});


const receiptPayload = { module: "M01", contract_version: "1", test_run: "ci-test", ci_run: "ci-run", source_count: "1", target_count: "1", held_count: "0", structure_only_count: "0", money_difference_cents: "0", blocking_issues: 0, decision_refs: ["D-DONO-0612-M14-LOTE1", "D-DONO-0712-M14-LOTE2", "D-DONO-0712-M14-MIDIA-PRAZO"], capability_id: "M01", kind: "acceptance", status: "passed", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), transformer_version: "v1", head_reachable: true, current: true };
const makeReceipt = (payload: typeof receiptPayload) => ({ ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") });
const fullReceipts = Array.from({ length: 13 }, (_, i) => { const id = `M${String(i + 1).padStart(2, "0")}`; return makeReceipt({ ...receiptPayload, module: id, capability_id: id }); });
const validReadiness = {
  evaluated_at_utc: "2027-01-01T00:00:00.000Z", acceptance_at_utc: "2026-12-22T03:00:00.000Z", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), transformer_version: "v1",
  receipts: fullReceipts,
  administrative_record: { accepted: true, responsible_ref: "admin-1", at_utc: "2026-12-22T03:00:00.000Z" },
  expected_areas: ["operations", "finance"], area_approvals: [{ area: "operations", accepted: true, responsible_ref: "area-1", at_utc: "2026-12-22T03:00:00.000Z" }, { area: "finance", accepted: true, responsible_ref: "area-2", at_utc: "2026-12-22T03:00:00.000Z" }],
  source_frozen: true, snapshot_matches: true, manifest_matches: true, versions_match: true,
  money_difference_cents: "0", fiscal_difference_count: "0", source_count: "100", target_count: "90", held_count: "8", structure_only_count: "2",
  indispensable_media_pending: 0, optional_media_pending: 0, non_blocking_issues: 0, optional_media_accepted: true, blocking_issues: 0, approved_flow_count: 89,
  batch_ref: "batch-1", contract_version: "1", rollback_proofs: [makeRollbackProof("pre_open"), makeRollbackProof("post_open")],
  t5_accepted: true, t7_accepted: true, restore_passed: true, pre_open_passed: true, post_open_passed: true,
  acceptance_rehearsal: true, phase_durations_ms: [100, 201], tests_and_acceptance_ms: 40, proposed_window_ms: 342, area_approvals_complete: true, administrative_approval: true,
  old_key_rotated: true, public_evidence_safe: true, external_effects: 0,
};

test("T-10A-06 a 11: cada condição obrigatória bloqueia individualmente", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements(validReadiness).consistent, true);
  for (const [field, value] of Object.entries({ money_difference_cents: "1", target_count: "89", fiscal_difference_count: "1", indispensable_media_pending: 1, approved_flow_count: 88, t5_accepted: false, t7_accepted: false, restore_passed: false, pre_open_passed: false, post_open_passed: false, area_approvals_complete: false, administrative_approval: false })) {
    assert.equal(inspectRehearsalMeasurements({ ...validReadiness, [field]: value }).consistent, false, field);
  }
});


test("T-10A-02 e 03: exige recibos únicos do snapshot e ensaio de aceite", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const receipt = validReadiness.receipts[0];
  for (const receipts of [fullReceipts.slice(1), [...fullReceipts, receipt], [{ ...receipt, snapshot_sha256: "c".repeat(64) }, ...fullReceipts.slice(1)], [{ ...receipt, kind: "technical_provisional" }, ...fullReceipts.slice(1)], [{ ...receipt, integrity_sha256: "0".repeat(64) }, ...fullReceipts.slice(1)]]) {
    assert.equal(inspectRehearsalMeasurements({ ...validReadiness, receipts }).consistent, false);
  }
});

test("T-10A-05: janela proposta menor que a medida bloqueia", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, proposed_window_ms: 341 }).consistent, false);
});

test("T-10A-02: conjunto esperado vazio ou duplicado não autoriza", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, expected_capabilities: [] }).consistent, false);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, expected_capabilities: ["core", "core"] }).consistent, false);
});

test("T-10A-02: recibo malformado não interrompe relatório fechado", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const receipt: Record<string, unknown> = { ...validReadiness.receipts[0] };
  receipt.extra = receipt;
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, receipts: [receipt, ...fullReceipts.slice(1)] }).consistent, false);
});

test("T-10A-10: prova de rollback exige o modo pedido e identificadores válidos", async () => {
  const { validateRollbackProof } = await import("../src/modules/legacy-import/cutover-gates.js");
  const proof = makeRollbackProof("pre_open");
  assert.equal(validateRollbackProof(proof, "pre_open").status, "passed");
  assert.equal(validateRollbackProof(proof, "post_open").status, "blocked");
  assert.equal(validateRollbackProof({}, "pre_open").status, "blocked");
});

test("T-10A-08: mídia opcional pendente exige aceite, prazo e responsável", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, optional_media_pending: 1 }).consistent, false);
});

test("T-10A-01: pendência não bloqueante exige aceite formal com prazo", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, non_blocking_issues: 1 }).consistent, false);
});

test("T-10A-08: aceite formal identifica pendência, responsável e prazo", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const approval = { issue_id: "issue-1", written: true, responsible_ref: "area-1", deadline_utc: "2027-01-20T00:00:00.000Z" };
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, optional_media_pending: 1, optional_media_ids: ["issue-1"], optional_media_approvals: [approval], evaluated_at_utc: "2027-01-01T00:00:00.000Z" }).consistent, true);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, non_blocking_issues: 1, non_blocking_issue_ids: ["issue-1"], non_blocking_approvals: [approval], evaluated_at_utc: "2027-01-01T00:00:00.000Z" }).consistent, true);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, non_blocking_issues: 1, non_blocking_issue_ids: ["issue-1"], non_blocking_approvals: [{ ...approval, deadline_utc: "2026-01-01T00:00:00.000Z" }], evaluated_at_utc: "2027-01-01T00:00:00.000Z" }).consistent, false);
});

test("T-10A-10: provas de rollback devem estar vinculadas ao snapshot e head do gate", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const pre = makeRollbackProof("pre_open");
  const post = makeRollbackProof("post_open");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, rollback_proofs: [pre, post] }).consistent, true);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, rollback_proofs: [pre, makeRollbackProof("post_open", { snapshot_sha256: "c".repeat(64) })] }).consistent, false);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, rollback_proofs: [pre] }).consistent, false);
});

test("T-10A-14: decisões respondidas devem constar no contrato", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const payload = { ...receiptPayload, decision_refs: ["D-DONO-0612-M14-LOTE1", "D-DONO-0712-M14-LOTE2"] };
  const receipt = { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
  const receipts = fullReceipts.map((item) => makeReceipt({ ...receiptPayload, module: item.module, capability_id: item.capability_id, decision_refs: payload.decision_refs }));
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, receipts }).consistent, false);
});

test("T-10A-14: ensaio de aceite não antecede prazo de mídia decidido", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, acceptance_at_utc: "2026-12-22T02:59:59.000Z" }).consistent, false);
});

test("T-10A-02 e 03: recibo coerente mas de outro snapshot ou ensaio provisório bloqueia", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  for (const payload of [{ ...receiptPayload, snapshot_sha256: "c".repeat(64) }, { ...receiptPayload, kind: "technical_provisional" }]) {
    const receipt = { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
    assert.equal(inspectRehearsalMeasurements({ ...validReadiness, receipts: [receipt, ...fullReceipts.slice(1)] }).consistent, false);
  }
});

test("T-10A-11: cada área precisa de aceite escrito identificado e datado", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const scope = { expected_areas: ["operations", "finance"], area_approvals: [{ area: "operations", accepted: true, responsible_ref: "area-1", at_utc: "2026-12-22T03:00:00.000Z" }, { area: "finance", accepted: true, responsible_ref: "area-2", at_utc: "2026-12-22T03:00:00.000Z" }] };
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, ...scope }).consistent, true);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, ...scope, area_approvals: [scope.area_approvals[0]] }).consistent, false);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, ...scope, area_approvals: [scope.area_approvals[0], scope.area_approvals[0]] }).consistent, false);
});

test("T-10A-11: consolidado administrativo exige responsável e aceite datado", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, administrative_record: undefined }).consistent, false);
});

test("T-10A-10: rollback sem contadores e integridade não é prova aprovada", async () => {
  const { validateRollbackProof } = await import("../src/modules/legacy-import/cutover-gates.js");
  const incomplete = { mode: "pre_open", status: "passed", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40) };
  assert.equal(validateRollbackProof(incomplete, "pre_open").status, "blocked");
});

function makeRollbackProof(mode: "pre_open" | "post_open", changes: Record<string, unknown> = {}) {
  const payload = { contract_version: "1", mode, batch_ref: "batch-1", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), started_at: "2026-12-22T03:00:00.000Z", finished_at: "2026-12-22T03:01:00.000Z", status: "passed", source_frozen: true, other_organizations_unchanged: true, captured_new_events: "2", replayed_new_events: "2", missing_events: "0", money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0", ...changes };
  return { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}

test("T-10A-10: rollback exige integridade, paridade e zero perda ou duplicidade", async () => {
  const { validateRollbackProof } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(validateRollbackProof(makeRollbackProof("post_open"), "post_open").status, "passed");
  for (const changes of [{ other_organizations_unchanged: false }, { missing_events: "1" }, { money_duplicates: "1" }, { fiscal_duplicates: "1" }, { business_data_loss: "1" }, { replayed_new_events: "1" }, { finished_at: "2026-12-22T02:00:00.000Z" }]) {
    assert.equal(validateRollbackProof(makeRollbackProof("post_open", changes), "post_open").status, "blocked");
  }
  assert.equal(validateRollbackProof({ ...makeRollbackProof("post_open"), integrity_sha256: "0".repeat(64) }, "post_open").status, "blocked");
});

test("T-10A-06: recibo com um centavo inexplicado bloqueia mesmo com hash válido", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  const payload = { ...receiptPayload, money_difference_cents: "1" };
  const receipt = { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, receipts: [receipt, ...fullReceipts.slice(1)] }).consistent, false);
});

test("T-10A-02: um único módulo e catálogo indicado pela entrada não comprovam cobertura integral", async () => {
  const { inspectRehearsalMeasurements } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, expected_capabilities: ["M01"], receipts: [fullReceipts[0]] }).consistent, false);
  assert.equal(inspectRehearsalMeasurements({ ...validReadiness, receipts: [fullReceipts[0]] }).consistent, false);
});