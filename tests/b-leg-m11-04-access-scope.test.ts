import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  canAccessScopedResource,
  canIssueErpSessionForCredential,
  resolveUserAccessScope,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";

test("sem grant operacional falha fechado; sem filial não significa organização inteira", () => {
  const scope = resolveUserAccessScope([]);

  assert.equal(canAccessScopedResource(scope, {}), false);
  assert.equal(canAccessScopedResource(scope, { branchId: "filial-a" }), false);
});

test("grant de organização é explícito e não nasce de identificador ausente", () => {
  const scope = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);

  assert.equal(canAccessScopedResource(scope, {}), true);
  assert.equal(canAccessScopedResource(scope, { yardId: "patio-b" }), true);
  assert.throws(
    () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: "forjado" }]),
    /organization_scope_must_not_have_resource/,
  );
});

test("filial, pátio, setor e autoridade exigem correspondência integral", () => {
  const scope = resolveUserAccessScope([
    { type: "BRANCH", resourceId: "filial-a" },
    { type: "YARD", resourceId: "patio-a" },
    { type: "TEAM", resourceId: "setor-a" },
    { type: "AUTHORITY", resourceId: "autoridade-a" },
  ]);

  assert.equal(
    canAccessScopedResource(scope, {
      branchId: "filial-a",
      yardId: "patio-a",
      teamId: "setor-a",
      authorityId: "autoridade-a",
    }),
    true,
  );
  assert.equal(canAccessScopedResource(scope, { branchId: "filial-b" }), false);
  assert.equal(canAccessScopedResource(scope, { yardId: "patio-b" }), false);
  assert.equal(canAccessScopedResource(scope, { teamId: "setor-b" }), false);
  assert.equal(canAccessScopedResource(scope, { authorityId: "autoridade-b" }), false);
});

test("credencial do portal da autoridade nunca recebe sessão ERP", () => {
  assert.equal(canIssueErpSessionForCredential("AUTHORITY_PORTAL"), false);
  assert.equal(canIssueErpSessionForCredential("ERP"), true);
});

test("migração prende tenant, forma exata do escopo, RLS e transação", async () => {
  const sql = await readFile(
    new URL(
      "../prisma/migrations/20261201200000_add_user_access_scopes/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );

  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /user_access_scopes_exact_scope_check/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "yard_id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "team_id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "jurisdiction_profile_id"\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
});
