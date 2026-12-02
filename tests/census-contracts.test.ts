import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRbacContract,
  buildT13Contract,
  contractPaths,
} from "../scripts/census-contracts.mjs";
import {
  DEFAULT_ROLES,
  PLATFORM_ROLES,
  ROLE_PERMISSIONS,
  TENANT_ASSIGNABLE_ROLES,
} from "../src/modules/core-saas/permissions/catalog.js";
import { evaluateRlsCensus, type RlsCatalogRow, type TenantModel } from "./helpers/census-db.js";

test("RBAC: catálogo igual ao contrato aprovado, por identidade, ordem e grants", () => {
  const expected = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
  assert.deepEqual([...DEFAULT_ROLES], expected.DEFAULT_ROLES);
  assert.deepEqual([...PLATFORM_ROLES], expected.PLATFORM_ROLES);
  assert.deepEqual([...TENANT_ASSIGNABLE_ROLES], expected.TENANT_ASSIGNABLE_ROLES);
  assert.deepEqual(Object.keys(ROLE_PERMISSIONS), expected.ROLE_PERMISSIONS_KEY_ORDER);
  assert.deepEqual(JSON.parse(JSON.stringify(ROLE_PERMISSIONS)), expected.ROLE_PERMISSIONS);
});

test("T13: histórico produz conjunto nominal não vazio e determinístico", () => {
  const first = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
  const second = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
  assert.ok(first.length > 0);
  assert.deepEqual(first, second);
  assert.equal(new Set(first).size, first.length);
});

test("censo RLS: tabela protegida sem FORCE é nominalmente identificada", () => {
  const models: TenantModel[] = [{ model: "Protected", table: "protected", tenantRequired: true }];
  const rows: RlsCatalogRow[] = [{ table: "protected", tenant_required: true, enabled: true, forced: false }];
  assert.deepEqual(evaluateRlsCensus(models, rows, new Set(), new Set()).unprotected, [
    { table: "protected", enabled: true, forced: false },
  ]);
});

test("censo RLS: troca de identidade com mesma cardinalidade não passa", () => {
  const models: TenantModel[] = [{ model: "Expected", table: "expected", tenantRequired: true }];
  const rows: RlsCatalogRow[] = [{ table: "replacement", tenant_required: true, enabled: true, forced: true }];
  const census = evaluateRlsCensus(models, rows, new Set(), new Set());
  assert.deepEqual(census.missing, ["expected"]);
  assert.deepEqual(census.unknownTenantRequired, ["replacement"]);
});
