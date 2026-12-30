import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { closeLegacyImport } from "../scripts/legacy-import/closeout.mjs";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import {
  CLOSEOUT_AUDIT_METADATA_KEYS,
  evaluateLegacyCloseout,
  legacyCloseoutAuditMetadata,
  LegacyCloseoutHttpError,
  LegacyCloseoutService,
} from "../src/modules/legacy-import/closeout.service.js";
import type { LegacyCloseoutChecklistInput, LegacyCloseoutReceipt } from "../src/modules/legacy-import/closeout.types.js";

const sha = (ch: string) => ch.repeat(64);
const digest = sha("a");
let now = new Date("2027-01-12T10:00:00.000Z");

const syntheticCloseout = JSON.parse(readFileSync(
  new URL("./fixtures/legacy-closeout-public-receipt.json", import.meta.url), "utf8",
)) as { receipt: LegacyCloseoutReceipt; evidence: LegacyCloseoutChecklistInput };

test("T-13B-01 · public closeout result matches the audited evidence digest", async () => {
  const { buildPublicCloseoutResult, verifyPublicCloseoutResult } = await import("../scripts/legacy-import/closeout-public.js");
  const report = buildPublicCloseoutResult(syntheticCloseout);
  assert.equal(report.evidence_sha256, syntheticCloseout.receipt.evidenceSha256);
  assert.equal(report.business_days.length, 5);
  assert.equal(report.active_flow_count, 89);
  assert.deepEqual(report.final_confirmations.map(({ role }) => role), ["group_admin", "operations_lead", "finance_lead"]);
  assert.equal(verifyPublicCloseoutResult(report, syntheticCloseout), true);
  assert.equal(verifyPublicCloseoutResult({ ...report, closed_at: "2027-01-13T00:00:00.000Z" }, syntheticCloseout), false);
  assert.throws(() => buildPublicCloseoutResult({
    ...syntheticCloseout,
    evidence: { ...syntheticCloseout.evidence, activeFlowReceiptSha256: "f".repeat(64) },
  }), /closeout_evidence_mismatch/);
});

test("T-13B-02 · public closeout result contains no forbidden evidence keys", async () => {
  const { buildPublicCloseoutResult, verifyPublicCloseoutResult } = await import("../scripts/legacy-import/closeout-public.js");
  const report = buildPublicCloseoutResult(syntheticCloseout);
  const json = JSON.stringify(report);
  assert.ok(!json.includes("synthetic_private_responsible") && !json.includes(syntheticCloseout.evidence.clientActionId));
  assert.deepEqual(report.accepted_pending_codes, ["synthetic_review"]);
  assert.equal(verifyPublicCloseoutResult({ ...report, tenant_id: "forbidden" }, syntheticCloseout), false);
  assert.equal(verifyPublicCloseoutResult({
    ...report,
    business_days: report.business_days.map((entry) => ({ ...entry, token: "forbidden" })),
  }, syntheticCloseout), false);
});

test("T-13B-03 · public closeout result records retain indefinitely and no deletion", async () => {
  const { buildPublicCloseoutResult, verifyPublicCloseoutResult } = await import("../scripts/legacy-import/closeout-public.js");
  const report = buildPublicCloseoutResult(syntheticCloseout);
  assert.deepEqual(report.retention, { mode: "retain_indefinitely", deletion_authorized: false });
  assert.equal(verifyPublicCloseoutResult({
    ...report, retention: { mode: "retain_indefinitely", deletion_authorized: true },
  }, syntheticCloseout), false);
  assert.throws(() => buildPublicCloseoutResult({
    ...syntheticCloseout, evidence: { ...syntheticCloseout.evidence, retentionMode: "delete" as never },
  }), /closeout_evidence_mismatch/);
});

function validInput(overrides: Partial<LegacyCloseoutChecklistInput> = {}): LegacyCloseoutChecklistInput {
  const domain = { receipts: "passed", transfers: "passed", fiscal: "passed", photos: "passed", queues: "passed" } as const;
  return {
    batchId: randomUUID(),
    clientActionId: randomUUID(),
    approvedHead: "b".repeat(40),
    cutoverReceiptSha256: digest,
    openedAt: "2027-01-05T00:00:00.000Z",
    approvedBusinessDaysUtc: ["2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-12"],
    businessDayReceipts: ["2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-12"].map((businessDayUtc) => ({
      approvedHead: "b".repeat(40), cutoverReceiptSha256: digest,
      businessDayUtc, domains: { ...domain },
    })),
    finalConfirmations: (["group_admin", "operations_lead", "finance_lead"] as const).map((role) => ({
      role, written: true, atUtc: "2027-01-12T09:00:00.000Z", digestSha256: digest,
    })),
    proofs: (["backup", "restore", "rollback_pre_open", "rollback_post_open"] as const).map((kind) => ({
      kind, digestSha256: digest, status: "passed",
    })),
    accessProbes: [
      { kind: "history_authorized", outcome: "passed", digestSha256: digest, atUtc: "2027-01-12T09:00:00.000Z" },
      { kind: "history_unauthorized", outcome: "denied", digestSha256: digest, atUtc: "2027-01-12T09:00:00.000Z" },
    ],
    temporaryCredentials: "revoked",
    temporaryCredentialsDigest: digest,
    orphanCounts: { orphanProcesses: 0, orphanTestDatabases: 0, orphanJobs: 0 },
    activeFlowCount: 89,
    activeFlowReceiptSha256: digest,
    retentionMode: "retain_indefinitely",
    incidents: [],
    ...overrides,
  };
}

function blocked(input: LegacyCloseoutChecklistInput, expected: string) {
  const evaluation = evaluateLegacyCloseout(input, now);
  assert.equal(evaluation.closed, false, `esperava bloqueio, recebeu closed=true`);
  assert.ok(evaluation.blockedBy.includes(expected as never), `esperava ${expected} em [${evaluation.blockedBy.join(",")}]`);
}

test("closeout rejects a gap in classified days", () => {
  const input = validInput();
  const businessDayReceipts = input.businessDayReceipts.map((receipt, i) =>
    i === 3 ? { ...receipt, businessDayUtc: "2027-01-11" } : receipt);
  blocked({ ...input, businessDayReceipts }, "followup_days");
});

test("closeout rejects receipts from another head", () => {
  blocked(validInput({ approvedHead: "c".repeat(40) }), "followup_days");
});

test("closeout rejects receipts from another cutover digest", () => {
  blocked(validInput({ cutoverReceiptSha256: sha("d") }), "followup_days");
});

test("closeout rejects fewer than five business-day receipts", () => {
  blocked(validInput({ businessDayReceipts: validInput().businessDayReceipts.slice(0, 4) }), "followup_days");
});

test("A-01 · closeout refuses to count a fifth day that has not arrived", () => {
  const evaluation = evaluateLegacyCloseout(validInput(), new Date("2027-01-11T23:59:59.999Z"));
  assert.equal(evaluation.closed, false);
  assert.ok(evaluation.blockedBy.includes("followup_days"));
});

test("A-01 · closeout rejects an impossible calendar date even if both inputs agree", () => {
  const input = validInput();
  const businessDayUtc = "2027-02-30";
  const approvedBusinessDaysUtc = [...input.approvedBusinessDaysUtc.slice(0, 4), businessDayUtc];
  const businessDayReceipts = [
    ...input.businessDayReceipts.slice(0, 4),
    { ...input.businessDayReceipts[4]!, businessDayUtc },
  ];
  const evaluation = evaluateLegacyCloseout({
    ...input, approvedBusinessDaysUtc, businessDayReceipts,
  }, new Date("2027-03-02T00:00:00.000Z"));
  assert.equal(evaluation.closed, false);
  assert.ok(evaluation.blockedBy.includes("followup_days"));
});

test("closeout requires all five post-cutover domains every day", () => {
  const input = validInput();
  const withoutFiscal = input.businessDayReceipts.map((receipt, index) => index === 0
    ? { ...receipt, domains: { ...receipt.domains, fiscal: undefined } }
    : receipt) as LegacyCloseoutChecklistInput["businessDayReceipts"];
  blocked(validInput({ businessDayReceipts: withoutFiscal }), "post_cutover_domain");
});

test("closeout requires group operations and finance confirmations", () => {
  blocked(validInput({ finalConfirmations: validInput().finalConfirmations.filter((c) => c.role !== "finance_lead") }), "final_confirmation");
});

test("closeout requires cutover backup restore and both rollback proofs", () => {
  blocked(validInput({ proofs: validInput().proofs.filter((p) => p.kind !== "rollback_post_open") }), "cutover_proof");
});

test("closeout requires exactly 89 approved active flows", () => {
  blocked(validInput({ activeFlowCount: 88 }), "active_flow_count");
});

test("closeout requires authorized pass and unauthorized denial probes", () => {
  const input = validInput();
  const flipped = input.accessProbes.map((probe) => probe.kind === "history_unauthorized"
    ? { ...probe, outcome: "passed" as const }
    : probe);
  blocked(validInput({ accessProbes: flipped }), "access_probe");
});

test("closeout requires revoked credentials and zero orphan counts", () => {
  blocked(validInput({ orphanCounts: { orphanProcesses: 0, orphanTestDatabases: 0, orphanJobs: 1 } }), "credentials_and_orphans");
});

test("grave incident cannot close without resolution or accepted owner deadline", () => {
  blocked(validInput({ incidents: [{ code: "MONEY_DIVERGENT", severity: "grave", state: "accepted_pending" }] }), "grave_incident");
});

test("closeout receipt and audit metadata obey positive allowlist", () => {
  const evaluation = evaluateLegacyCloseout(validInput(), now);
  assert.equal(evaluation.closed, true);
  const forbidden = ["path", "bucket", "storage_key", "token", "tenant_id", "base64", "payload", "email", "name", "content"];
  for (const key of CLOSEOUT_AUDIT_METADATA_KEYS) {
    assert.ok(!forbidden.includes(key as never), `chave proibida ${key} na allowlist`);
  }
  const metadata = legacyCloseoutAuditMetadata(evaluation);
  for (const key of Object.keys(metadata)) {
    assert.ok(CLOSEOUT_AUDIT_METADATA_KEYS.some((allowed) => allowed === key), `chave ${key} fora da allowlist`);
  }
  assert.equal(metadata.evidenceSha256, evaluation.evidenceSha256);
});

function actor(overrides: Partial<AuthenticatedActor> = {}): AuthenticatedActor {
  return {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["platform_admin"],
    permissions: ["platform:legacy-import:run"],
    explicitPermissions: true,
    ...overrides,
  };
}

test("closeout requires platform role and platform legacy import permission", async () => {
  const unreachable = { async closeAtomically(): Promise<LegacyCloseoutReceipt> { throw new Error("unexpected"); } };
  const input = validInput();
  await assert.rejects(
    new LegacyCloseoutService(unreachable).close(actor({ permissions: [] }), input),
    (error: unknown) => error instanceof LegacyCloseoutHttpError && error.reason === "permission_required",
  );
  await assert.rejects(
    new LegacyCloseoutService(unreachable).close(actor({ roles: ["tenant_admin"] }), input),
    (error: unknown) => error instanceof LegacyCloseoutHttpError && error.reason === "platform_role_required",
  );
  // Controle positivo: ator autorizado chega ao repository.
  const receipt: LegacyCloseoutReceipt = {
    batchId: input.batchId, status: "closed", evidenceSha256: sha("c"),
    closedAt: "2027-01-12T10:00:00.000Z", idempotentReplay: false, acceptedPendingCodes: [],
  };
  const recording = { async closeAtomically() { return receipt; } };
  assert.deepEqual(await new LegacyCloseoutService(recording, () => now).close(actor(), input), receipt);
});

test("closeout adapter forbids direct execution and requires authenticated service", async () => {
  await assert.rejects(closeLegacyImport(undefined, actor(), {}), /legacy_closeout_service_required/);
  await assert.rejects(closeLegacyImport({ notClose: () => null }, actor(), {}), /legacy_closeout_service_required/);
  const service = { async close(_a: unknown, _i: unknown) { return { forwarded: true }; } };
  assert.deepEqual(await closeLegacyImport(service, actor(), {}), { forwarded: true });

  const script = fileURLToPath(new URL("../scripts/legacy-import/closeout.mjs", import.meta.url));
  const direct = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /direct_execution_forbidden/);
});
