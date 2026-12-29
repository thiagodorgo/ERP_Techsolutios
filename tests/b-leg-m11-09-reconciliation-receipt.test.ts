import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseLegacyProfileMap,
  resolveLegacyPermissionMapping,
  type LegacyProfileMapInput,
} from "../src/modules/legacy-import/legacy-permission-mapping.js";
import {
  buildLegacyUserReconciliationReceipt,
  type LegacyUserReconciliationTrial,
} from "../src/modules/legacy-import/legacy-user-reconciliation-receipt.js";
import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";

// Saída sintética no formato de entrada do parser, após o tratamento de F10 e TIT.
const profileMap: LegacyProfileMapInput = {
  version: "map-v1",
  approvedByRole: "group_admin",
  entries: [
    { legacyProfileKey: "12", userKind: "company", categories: "CONS+PAGAR", capabilities: ["F06", "F07"], undetermined: ["F10"] },
    { legacyProfileKey: "12", userKind: "authority", categories: "AUT", capabilities: [], undetermined: [] },
  ],
};

function makeTrial(importBatchId: string, mapInput = profileMap): LegacyUserReconciliationTrial {
  const map = parseLegacyProfileMap(mapInput);
  const cutoverAt = new Date("2026-06-30T12:00:00Z");
  const dispositions = [
    { sourceKey: "s1", yardId: "y1", recent: true, changes: {} },
    { sourceKey: "s2", yardId: "y1", recent: true, changes: {} },
    { sourceKey: "s3", yardId: "y2", recent: false, changes: { us_autoridade: "42" } },
    { sourceKey: "s4", yardId: "y2", recent: false, changes: { us_status: 0 } },
    { sourceKey: "s5", yardId: "y1", recent: true, changes: { us_nome: null } },
    { sourceKey: "s6", yardId: "y1", recent: true, changes: { us_nivel: "unmapped" } },
    { sourceKey: "s7", yardId: "y1", recent: true, changes: {} },
  ].map(({ sourceKey, yardId, recent, changes }) => {
    const row: LegacyUserRow = {
      ...Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow,
      us_id: sourceKey,
      us_nome: "fixture-private-name",
      us_email: `${sourceKey}@example.invalid`,
      us_fantasia: "fixture-private-payload",
      us_status: 1,
      us_nivel: "12",
      ...changes,
    };
    const decision = reconcileLegacyUser(row, {
      cutoverAt,
      businessTimeZone: "UTC",
      activityEvidence: recent ? { occurredAt: cutoverAt, sourceRef: "activity", unambiguous: true } : undefined,
      organizationMapping: { version: "org-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
      permissionMapping: resolveLegacyPermissionMapping(row, map),
      operationalScopeResolved: sourceKey !== "s7",
    });
    return {
      unitId: "u1",
      yardId,
      decision,
      ...(sourceKey === "s2" ? {
        humanReview: { auditRef: `${importBatchId}-review`, confirmedRoleKeys: ["legacy_consultation" as const] },
      } : {}),
    };
  });
  return { importBatchId, sourceBatchId: "source-v1", dictionaryVersion: "dictionary-v1", profileMap: mapInput, dispositions };
}

const expectedSourceKeys = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"];
const requiredRoles = [
  { unitId: "u1", yardId: "y1", roleKey: "legacy_consultation" },
  { unitId: "u1", yardId: "y1", roleKey: "legacy_yard_operator" },
  { unitId: "u1", yardId: "y2", roleKey: "legacy_consultation" },
  { unitId: "u2", yardId: "y1", roleKey: "legacy_consultation" },
] as const;

const first = makeTrial("run-1");
const second = makeTrial("run-2");

function receipt(left = first, right = second) {
  return buildLegacyUserReconciliationReceipt({ expectedSourceKeys, requiredRoles, trials: [left, right] });
}

test("T-REC-01: sugestão e retenção não contam como revisão humana nem cobrem papel obrigatório", () => {
  const reordered = { ...second, dispositions: [...second.dispositions].reverse() };
  const result = receipt(first, reordered);
  assert.deepEqual(result.importBatchIds, ["run-1", "run-2"]);
  assert.equal(result.permissionMappingVersion, "map-v1");
  assert.equal(result.dictionaryVersion, "dictionary-v1");
  assert.deepEqual(result.counts, { classified: 7, reviewed: 1, awaitingInvitation: 2, retained: 5, missing: 0 });
  assert.deepEqual(result.uncoveredRequiredRoles, requiredRoles.slice(1));
  assert.deepEqual(result.dispositions.map(({ status }) => status), [
    "awaiting_invitation", "awaiting_invitation", "authority_review", "blocked_historical",
    "identity_pending", "permission_pending", "scope_pending",
  ]);

  const [suggested, reviewed, authority, retained] = result.dispositions;
  assert.deepEqual(suggested.suggestedRoleKeys, ["legacy_consultation"]);
  assert.deepEqual(suggested.suggestedPermissionKeys, [
    "financial_payables:create", "financial_payables:read", "financial_payables:update",
    "suppliers:create", "suppliers:read", "suppliers:update",
  ]);
  assert.deepEqual(suggested.withheldCapabilities, ["F10"]);
  assert.equal(suggested.reviewed, false);
  assert.deepEqual(suggested.confirmedRoleKeys, []);
  assert.deepEqual(reviewed.confirmedRoleKeys, ["legacy_consultation"]);
  assert.equal(authority.reason, "authority_without_recent_proof");
  assert.equal(authority.nextAction, "review_authority_individually");
  assert.equal(authority.mappingIssue, "authority_portal_only");
  assert.deepEqual(authority.suggestedRoleKeys, []);
  assert.equal(retained.reason, "legacy_inactive");
  assert.equal(retained.nextAction, "request_reactivation_review");
  assert.deepEqual(retained.withheldCapabilities, ["F10"]);

  assert.doesNotMatch(JSON.stringify(result),
    /"name"|"normalizedEmail"|"historicalPayload"|fixture-private|example\.invalid|run-[12]-review/);
});

test("T-REC-01: recusa a mesma execução, outro lote de origem e dicionário divergente", () => {
  assert.throws(() => receipt(first, { ...second, importBatchId: "run-1" }), /^Error: legacy_receipt_distinct_batches_required$/);
  assert.throws(() => receipt(first, { ...second, sourceBatchId: "another-source" }), /^Error: legacy_receipt_source_batch_mismatch$/);
  assert.throws(() => receipt(first, { ...second, dictionaryVersion: "dictionary-v2" }), /^Error: legacy_receipt_dictionary_mismatch$/);
});

test("T-REC-01: recusa versão ou conteúdo do mapa divergente e exige aprovação do administrador", () => {
  const nextVersion = makeTrial("run-2", { ...profileMap, version: "map-v2" });
  assert.throws(() => receipt(first, nextVersion), /^Error: legacy_receipt_map_mismatch$/);

  const changedMap = makeTrial("run-2", {
    ...profileMap,
    entries: [...profileMap.entries, {
      legacyProfileKey: "13", userKind: "company", categories: "CONS", capabilities: [], undetermined: [],
    }],
  });
  assert.throws(() => receipt(first, changedMap), /^Error: legacy_receipt_map_mismatch$/);
  assert.throws(() => receipt(first, { ...second, profileMap: { ...profileMap, approvedByRole: "other" } }),
    /^Error: legacy_profile_map_unapproved$/);

  const reordered = makeTrial("run-2", { ...profileMap, entries: [...profileMap.entries].reverse() });
  assert.deepEqual(receipt(first, reordered), receipt());
});

test("T-REC-01: recusa origem faltante nos dois ensaios, repetida ou fora do manifesto", () => {
  const missingInBoth = (trial: LegacyUserReconciliationTrial) => ({ ...trial, dispositions: trial.dispositions.slice(1) });
  assert.throws(() => receipt(missingInBoth(first), missingInBoth(second)), /^Error: legacy_receipt_origin_missing$/);

  const [entry, ...rest] = second.dispositions;
  assert.throws(() => receipt(first, { ...second, dispositions: [entry, entry, ...rest] }),
    /^Error: legacy_receipt_origin_repeated$/);
  const unexpected = { ...entry, decision: { ...entry.decision, sourceKey: "unknown" } };
  assert.throws(() => receipt(first, { ...second, dispositions: [unexpected, ...rest] }),
    /^Error: legacy_receipt_origin_unexpected$/);
});

test("T-REC-01: recusa disposição ou pátio divergente, mapa incorreto por origem e revisão sem referência", () => {
  const [entry, ...rest] = second.dispositions;
  const withEntry = (replacement: typeof entry) => ({ ...second, dispositions: [replacement, ...rest] });

  const differentReason = { ...entry, decision: { ...entry.decision, reason: "email_invalid" } };
  assert.throws(() => receipt(first, withEntry(differentReason)), /^Error: legacy_receipt_disposition_mismatch$/);
  assert.throws(() => receipt(first, withEntry({ ...entry, yardId: "y2" })), /^Error: legacy_receipt_disposition_mismatch$/);

  const stale = { ...entry, decision: { ...entry.decision, permissionMappingVersion: "map-v0" } };
  assert.throws(() => receipt(first, withEntry(stale)), /^Error: legacy_receipt_disposition_map_mismatch$/);

  const withoutReference = { ...entry, humanReview: { auditRef: " ", confirmedRoleKeys: [] } };
  assert.throws(() => receipt(first, withEntry(withoutReference)), /^Error: legacy_receipt_review_ref_required$/);
});

test("T-2812-M11-2: cada revisão individual precisa de evidência própria nos dois ensaios", () => {
  const reusedOnAnotherOrigin = (trial: LegacyUserReconciliationTrial) => ({
    ...trial,
    dispositions: trial.dispositions.map((entry, index) => index === 0
      ? { ...entry, humanReview: trial.dispositions[1].humanReview }
      : entry),
  });
  assert.throws(() => receipt(reusedOnAnotherOrigin(first), reusedOnAnotherOrigin(second)), {
    message: "legacy_receipt_review_ref_reused",
  });

  const reusedInAnotherTrial = {
    ...second,
    dispositions: second.dispositions.map((entry, index) => index === 1
      ? { ...entry, humanReview: first.dispositions[1].humanReview }
      : entry),
  };
  assert.throws(() => receipt(first, reusedInAnotherTrial), {
    message: "legacy_receipt_review_ref_reused",
  });
});

test("T-2812-M11-2: revisão de conta retida não cobre o papel obrigatório do pátio", () => {
  const retainReviewedAccount = (trial: LegacyUserReconciliationTrial) => ({
    ...trial,
    dispositions: trial.dispositions.map((entry, index) => index === 1
      ? { ...entry, decision: {
          ...entry.decision,
          status: "blocked_historical" as const,
          reason: "legacy_inactive",
          nextAction: "request_reactivation_review",
        } }
      : entry),
  });
  const result = receipt(retainReviewedAccount(first), retainReviewedAccount(second));
  assert.equal(result.counts.reviewed, 1);
  assert.equal(result.counts.retained, 6);
  assert.deepEqual(result.uncoveredRequiredRoles, requiredRoles);
});
