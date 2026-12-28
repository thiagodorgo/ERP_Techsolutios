import assert from "node:assert/strict";
import test from "node:test";

import { assertLegacyArchiveProjection } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import {
  assertLegacyUserManifest,
  deterministicLegacyUserId,
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  reconcileLegacyUsers,
  subtractCalendarMonths,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";

import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const PROFILE_MAP = syntheticLegacyProfileMap([{ legacyProfileKey: "PERFIL-A", categories: "CONS" }]);
const CUTOVER = new Date("2026-12-01T15:00:00.000Z");
const TIME_ZONE = "America/Sao_Paulo";

function row(overrides: Partial<Record<(typeof LEGACY_USER_COLUMNS)[number], unknown>> = {}): LegacyUserRow {
  const base = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as Record<(typeof LEGACY_USER_COLUMNS)[number], unknown>;
  return {
    ...base,
    us_id: "LEG-001",
    us_cod: "COD-001",
    us_nome: "Pessoa Sintética",
    us_email: "usuario@example.invalid",
    us_status: "S",
    us_empresa: "EMP-A",
    us_empresa_acesso: "EMP-A",
    us_nivel: "PERFIL-A",
    ...overrides,
  };
}

function context(user = row(), activityAt = new Date("2026-06-01T15:00:00.000Z")) {
  return {
    cutoverAt: CUTOVER,
    businessTimeZone: TIME_ZONE,
    activityEvidence: { occurredAt: activityAt, sourceRef: "evento-sintetico-1", unambiguous: true },
    organizationMapping: { version: "mapa-organizacoes-v1", approvedByRole: "group_admin" as const, bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(user, PROFILE_MAP),
    operationalScopeResolved: true,
  };
}

test("B-LEG-M11-02: manifesto contém exatamente as 28 colunas", () => {
  assert.equal(LEGACY_USER_COLUMNS.length, 28);
  assert.doesNotThrow(() => assertLegacyUserManifest([...LEGACY_USER_COLUMNS]));
  assert.throws(() => assertLegacyUserManifest(LEGACY_USER_COLUMNS.slice(1)), /legacy_user_manifest_mismatch/);
  assert.throws(() => assertLegacyUserManifest([...LEGACY_USER_COLUMNS, "campo_inventado"]), /campo_inventado/);
});

test("B-LEG-M11-02: corte usa seis meses de calendário no fuso parametrizado e inclui a borda", () => {
  assert.equal(subtractCalendarMonths(CUTOVER, TIME_ZONE, 6).toISOString(), "2026-06-01T15:00:00.000Z");
  assert.equal(reconcileLegacyUser(row(), context()).status, "awaiting_invitation");
  assert.equal(reconcileLegacyUser(row(), context(row(), new Date("2026-06-01T14:59:59.999Z"))).status, "blocked_historical");
});

test("B-LEG-M11-02: 579 origens têm destino e nenhuma coluna desaparece", () => {
  const rows = Array.from({ length: 579 }, (_, index) => row({ us_id: `LEG-${index + 1}`, us_email: `usuario-${index + 1}@example.invalid` }));
  const decisions = reconcileLegacyUsers(rows, (user) => context(user));
  assert.equal(decisions.length, 579);
  assert.equal(new Set(decisions.map((item) => item.sourceKey)).size, 579);
  assert.ok(decisions.every((item) => item.status === "awaiting_invitation" && Object.keys(item.historicalPayload).length === 25));
});

test("B-LEG-M11-02: segredo antigo nunca entra na projeção histórica ou em credencial", () => {
  const decision = reconcileLegacyUser(row({ us_senha: "sentinela-senha", us_key: "sentinela-totp", us_recuperar_senha: "sentinela-token" }), context());
  const serialized = JSON.stringify(decision);
  assert.doesNotMatch(serialized, /sentinela-(senha|totp|token)/);
  assert.doesNotThrow(() => assertLegacyArchiveProjection("usuarios", decision.historicalPayload));
});

test("B-LEG-M11-02: e-mail é normalizado antes de detectar duplicidade e nenhuma origem é fundida", () => {
  const decisions = reconcileLegacyUsers(
    [row({ us_id: "LEG-A", us_email: " Usuario@Example.Invalid " }), row({ us_id: "LEG-B", us_email: "usuario@example.invalid" })],
    (user) => context(user),
  );
  assert.deepEqual(decisions.map((item) => item.status), ["identity_pending", "identity_pending"]);
  assert.notEqual(deterministicLegacyUserId("00000000-0000-4000-8000-000000000001", decisions[0].sourceKey), deterministicLegacyUserId("00000000-0000-4000-8000-000000000001", decisions[1].sourceKey));
  assert.notEqual(deterministicLegacyUserId("00000000-0000-4000-8000-000000000001", "LEG-A"), deterministicLegacyUserId("00000000-0000-4000-8000-000000000002", "LEG-A"));
});

test("B-LEG-M11-02: status, exclusão, vínculo, permissão e autoridade falham fechados", () => {
  assert.equal(reconcileLegacyUser(row({ us_status: "N" }), context()).reason, "legacy_inactive");
  assert.equal(reconcileLegacyUser(row({ us_apagado: "S" }), context()).reason, "legacy_deleted");
  assert.equal(reconcileLegacyUser(row(), { ...context(), organizationMapping: undefined }).status, "scope_pending");
  assert.equal(reconcileLegacyUser(row(), { ...context(), permissionMapping: resolveLegacyPermissionMapping(row(), undefined) }).status, "permission_pending");
  assert.equal(reconcileLegacyUser(row(), { ...context(), operationalScopeResolved: false }).status, "scope_pending");
  assert.equal(reconcileLegacyUser(row({ us_autoridade: "S" }), { ...context(), activityEvidence: undefined }).status, "authority_review");
});

test("B-LEG-M11-02: mapa de organização exige versão aprovada pelo papel responsável", () => {
  const decision = reconcileLegacyUser(row(), {
    ...context(),
    organizationMapping: { version: "mapa-v2", approvedByRole: "group_admin", bothCompaniesResolved: true },
  });
  assert.equal(decision.organizationMappingVersion, "mapa-v2");
  assert.equal(decision.status, "awaiting_invitation");
  const unapproved = reconcileLegacyUser(row(), {
    ...context(),
    organizationMapping: { version: "mapa-v3", approvedByRole: "outro_papel", bothCompaniesResolved: true },
  } as Parameters<typeof reconcileLegacyUser>[1]);
  assert.equal(unapproved.organizationMappingVersion, null);
  assert.equal(unapproved.status, "scope_pending");
});
test("B-LEG-M11-02: prova de atividade sem referência auditável falha fechada", () => {
  const decision = reconcileLegacyUser(row(), {
    ...context(),
    activityEvidence: {
      occurredAt: new Date("2026-12-01T14:00:00.000Z"),
      sourceRef: "   ",
      unambiguous: true,
    },
  });

  assert.equal(decision.status, "identity_pending");
  assert.equal(decision.reason, "activity_evidence_not_auditable");
});
