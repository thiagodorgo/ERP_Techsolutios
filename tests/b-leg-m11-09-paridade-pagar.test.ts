import assert from "node:assert/strict";
import test from "node:test";

import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { canActOnTitle } from "../src/modules/financial-titles/financial-title.access.js";
import {
  parseLegacyProfileMap,
  resolveLegacyPermissionMapping,
} from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";

const cases = [
  {
    name: "perfil que só pagava, com F10 e F11 duvidosas",
    capabilities: ["F06", "F07"],
    undetermined: ["F10", "F11"],
  },
  {
    // F02 deixa a troca de M-11 passar pela validação para que o predicado de título a detecte.
    name: "recorte PAGAR com F02 e F11 certa",
    capabilities: ["F02", "F06", "F07", "F11"],
    undetermined: ["F10"],
  },
] as const;

for (const { name, capabilities, undetermined } of cases) {
  test(`B-LEG-M11-09 T-11: autoriza só contas a pagar e anota letras retidas (${name})`, () => {
    const legacyProfileKey = "perfil-pagar";
    const map = parseLegacyProfileMap({
      version: "mapa-paridade-v1",
      approvedByRole: "group_admin",
      entries: [{
        legacyProfileKey,
        userKind: "company",
        categories: "CONS+PAGAR",
        capabilities,
        undetermined,
      }],
    });
    const emptyRow = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
    const mapping = resolveLegacyPermissionMapping({
      ...emptyRow,
      us_id: "conta-sintetica",
      us_nivel: legacyProfileKey,
    }, map);

    assert.equal(mapping.resolved, true);
    assert.deepEqual(mapping.roleKeys, ["legacy_consultation"]);
    const rolePermissions = mapping.roleKeys.flatMap((role) => LEGACY_ACCESS_ROLE_PERMISSIONS[role]);
    assert.deepEqual(rolePermissions.filter((permission) => permission.startsWith("financial_titles:")), []);

    const actor = { permissions: mapping.permissionKeys };
    for (const action of ["read", "create", "update"] as const) {
      assert.equal(canActOnTitle(actor, action, "payable"), true, `pagar/${action}`);
      assert.equal(canActOnTitle(actor, action, "receivable"), false, `receber/${action}`);
    }

    assert.deepEqual(mapping.permissionKeys, [
      "financial_payables:read", "financial_payables:create", "financial_payables:update",
      "suppliers:read", "suppliers:create", "suppliers:update",
    ]);
    assert.deepEqual(mapping.withheldCapabilities, ["F10", "F11"]);
    const permissions = [...rolePermissions, ...mapping.permissionKeys];
    assert.deepEqual(permissions.filter((permission) => permission.startsWith("fiscal_documents:")), []);
  });
}
