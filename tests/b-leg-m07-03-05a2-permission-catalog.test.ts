import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PERMISSION_CATALOG,
  DELEGATED_ONLY_PERMISSIONS,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M07-03 (03a-2) + B-LEG-M07-05 (05a-2):
//  - screen:patios:processo:cte — tela do CT-e, concedida a tenant_admin/manager/finance (P-03-2, decisoes-dono.md:1386).
//  - fiscal_documents:manual_entry — ação de lançar DF-e à mão, BLOQUEADA para todos os papéis (P-2 aberta).

test("chave de tela do CT-e está no catálogo e chega a tenant_admin, manager e finance", () => {
  assert.ok(PERMISSION_CATALOG.includes("screen:patios:processo:cte"), "screen:patios:processo:cte no catálogo");
  assert.ok(!ROLE_PERMISSIONS.super_admin.includes("screen:patios:processo:cte"));
  assert.ok(!ROLE_PERMISSIONS.platform_admin.includes("screen:patios:processo:cte"));
  assert.ok(ROLE_PERMISSIONS.tenant_admin.includes("screen:patios:processo:cte"));
  assert.ok(ROLE_PERMISSIONS.manager.includes("screen:patios:processo:cte"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("screen:patios:processo:cte"));
});

test("fiscal_documents:manual_entry é identidade delegável, sem herança por nenhum papel", () => {
  assert.ok(PERMISSION_CATALOG.includes("fiscal_documents:manual_entry"), "fiscal_documents:manual_entry no catálogo");
  assert.ok(DELEGATED_ONLY_PERMISSIONS.includes("fiscal_documents:manual_entry"));
  // Nascida bloqueada: nenhum dos três admins herda (D-DONO 12/12).
  assert.ok(!ROLE_PERMISSIONS.super_admin.includes("fiscal_documents:manual_entry"));
  assert.ok(!ROLE_PERMISSIONS.platform_admin.includes("fiscal_documents:manual_entry"));
  assert.ok(!ROLE_PERMISSIONS.tenant_admin.includes("fiscal_documents:manual_entry"));
  assert.ok(!ROLE_PERMISSIONS.manager.includes("fiscal_documents:manual_entry"));
  assert.ok(!ROLE_PERMISSIONS.finance.includes("fiscal_documents:manual_entry"));
});