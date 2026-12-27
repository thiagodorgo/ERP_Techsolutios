import assert from "node:assert/strict";
import test from "node:test";

import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserContext,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";

function row(overrides: Partial<LegacyUserRow>): LegacyUserRow {
  const empty = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  return {
    ...empty,
    us_id: "LEG-001",
    us_nome: "Pessoa Sintética",
    us_email: "usuario@example.invalid",
    us_status: "S",
    ...overrides,
  };
}

const context: LegacyUserContext = {
  cutoverAt: new Date("2026-12-01T15:00:00Z"),
  businessTimeZone: "America/Sao_Paulo",
  organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
  permissionMappingResolved: false,
  operationalScopeResolved: true,
};

for (const id of ["42", 42]) {
  test(`B-LEG-M11-09 T-12: us_autoridade ${JSON.stringify(id)} é id e a conta parada vai para a revisão de autoridade`, () => {
    const user = row({ us_autoridade: id });
    for (const permissionMappingResolved of [false, true]) {
      const { status, reason, nextAction } = reconcileLegacyUser(user, { ...context, permissionMappingResolved });
      assert.deepEqual({ status, reason, nextAction }, {
        status: "authority_review",
        reason: "authority_without_recent_proof",
        nextAction: "review_authority_individually",
      });
    }
  });
}

test("B-LEG-M11-09 T-12: marcador vazio ou zero segue o fluxo da empresa", () => {
  for (const id of [0, "0", " 0 ", "", "  ", null]) {
    const user = row({ us_autoridade: id });
    assert.equal(reconcileLegacyUser(user, context).status, "permission_pending", JSON.stringify(id));
    const result = reconcileLegacyUser(user, { ...context, permissionMappingResolved: true });
    assert.equal(result.reason, "outside_activity_window", JSON.stringify(id));
  }
});

test("B-LEG-M11-09 T-12: us_id_s2p sozinho não identifica autoridade", () => {
  const user = row({ us_id_s2p: 1 });
  const result = reconcileLegacyUser(user, { ...context, permissionMappingResolved: true });
  assert.equal(result.status, "blocked_historical");
  assert.equal(result.reason, "outside_activity_window");
});

test("B-LEG-M11-09 T-12: autoridade apagada ou inativa fica bloqueada", () => {
  const deleted = row({ us_autoridade: 42, us_apagado: "S" });
  const inactive = row({ us_autoridade: 42, us_status: "N" });
  for (const permissionMappingResolved of [false, true]) {
    const reconciliationContext = { ...context, permissionMappingResolved };
    const deletedResult = reconcileLegacyUser(deleted, reconciliationContext);
    assert.equal(deletedResult.status, "blocked_historical");
    assert.equal(deletedResult.reason, "legacy_deleted");
    const inactiveResult = reconcileLegacyUser(inactive, reconciliationContext);
    assert.equal(inactiveResult.status, "blocked_historical");
    assert.equal(inactiveResult.reason, "legacy_inactive");
  }
});

test("B-LEG-M11-09 T-12: autoridade parada aguarda a organização antes da revisão", () => {
  const result = reconcileLegacyUser(row({ us_autoridade: 42 }), { ...context, organizationMapping: undefined });
  assert.equal(result.status, "scope_pending");
  assert.equal(result.reason, "organization_mapping_unresolved");
});

test("B-LEG-M11-09 T-12: autoridade recente continua sujeita ao mapa de permissão", () => {
  const result = reconcileLegacyUser(row({ us_autoridade: 42 }), {
    ...context,
    activityEvidence: { occurredAt: new Date("2026-11-30T15:00:00Z"), sourceRef: "atividade-1", unambiguous: true },
  });
  assert.equal(result.status, "permission_pending");
  assert.equal(result.reason, "permission_mapping_unresolved");
});
