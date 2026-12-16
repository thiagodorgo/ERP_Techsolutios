import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M10-05p — identidade e grants de `legacy_import:write` (decisao do dono: decisoes-dono.md:1606-1610).
// Regra imutável: a chave pertence somente a `tenant_admin` e `platform_admin`; super_admin e todos os demais
// papéis ficam excluídos. Estes quatro testes derivam o conjunto de papéis concedidos DIRETAMENTE de
// `Object.entries(ROLE_PERMISSIONS)` — nunca de uma lista manual de expectativa — e leem o evento de censo.

const CHAVE = "legacy_import:write";

// Censo real dos papéis cujo `ROLE_PERMISSIONS[role]` contém a chave (fonte única, derivada).
function grantedRoles(): string[] {
  return Object.entries(ROLE_PERMISSIONS)
    .filter(([, permissions]) => (permissions as readonly string[]).includes(CHAVE))
    .map(([role]) => role)
    .sort();
}

test("T-05P-01: o catálogo contém `legacy_import:write` exatamente uma vez", () => {
  // A chave é identidade única no catálogo; nenhum spread/alias legado duplica o item.
  assert.equal(
    (PERMISSION_CATALOG as readonly string[]).filter((permission) => permission === CHAVE).length,
    1,
    "legacy_import:write aparece uma única vez no PERMISSION_CATALOG",
  );
});

test("T-05P-02: o conjunto de papéis concedidos é exatamente {tenant_admin, platform_admin}", () => {
  // Igualdade exata com os dois únicos permitidos. Vermelha na base (chave ausente) e com qualquer
  // implementação que inclua super_admin ou um terceiro papel.
  assert.deepEqual(grantedRoles(), ["platform_admin", "tenant_admin"]);
});

test("T-05P-03: os cinco papéis negados e super_admin não recebem a chave (derivado do mesmo censo)", () => {
  const granted = grantedRoles();

  // Igualdade exata exigida por E-CRIT-02 (plano linha 580): o censo real é igual aos dois permitidos.
  assert.deepEqual(granted, ["platform_admin", "tenant_admin"]);

  // Negativa nominal derivada do MESMO conjunto — nenhum papel atual recebe fora dos dois permitidos.
  const negados = ["super_admin", "operator", "manager", "finance", "field_technician", "auditor"] as const;
  for (const papel of negados) {
    assert.equal(granted.includes(papel), false, `${papel} não recebe ${CHAVE}`);
  }

  // Qualquer papel atual ou futuro fora dos dois permitidos reprova por igualdade exata (não por lista aberta).
  for (const papel of Object.keys(ROLE_PERMISSIONS)) {
    const permitido = papel === "tenant_admin" || papel === "platform_admin";
    assert.equal(granted.includes(papel), permitido, `papel ${papel} fora/denro do conjunto permitido`);
  }
});

test("T-05P-04: o evento de censo declara um catalog-only e exatamente dois grants, na ordem declarada", () => {
  const evento = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/census-contracts/rbac/changes/b-leg-m10-05p-legacy-import-write-rbac.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    operations: Array<
      | { kind: "grant"; role: string; permission: string; after: string }
      | { kind: "catalog-only"; key: string; after: string }
    >;
  };

  // Ordem declarada exata (emenda 05p-3.1): grants ancorados em read_holds e catalog-only em read_reconciliation.
  assert.deepEqual(evento.operations, [
    { kind: "grant", role: "tenant_admin", permission: "legacy_import:write", after: "legacy_import:read_holds" },
    { kind: "grant", role: "platform_admin", permission: "legacy_import:write", after: "legacy_import:read_holds" },
    { kind: "catalog-only", key: "legacy_import:write", after: "legacy_import:read_reconciliation" },
  ]);
});