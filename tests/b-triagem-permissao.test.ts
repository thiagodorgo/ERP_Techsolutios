import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// Quem atende e o pátio veem e aceitam; os administradores de plataforma ficam fora e o da organização entra por nome.
// O 403 por rota, com sessão real, está em b-triagem-alcance-db.

const LE_E_ACEITA = [
  "tenant_admin", "manager", "field_dispatcher", "operator", "legacy_yard_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
];
const SO_LE = ["viewer", "auditor", "legacy_consultation", "legacy_management_consultation", "legacy_release_operator"];

const quemTem = (chave: string) =>
  Object.entries(ROLE_PERMISSIONS as Record<string, readonly string[]>).filter(([, chaves]) => chaves.includes(chave)).map(([papel]) => papel).sort();

test("TRI chaves: quem vê os pedidos é a lista decidida, e só ela", () => {
  assert.deepEqual(quemTem("authority_removals:read"), [...LE_E_ACEITA, ...SO_LE].sort());
});

test("TRI chaves: quem completa e aceita é a lista decidida, e só ela", () => {
  assert.deepEqual(quemTem("authority_removals:receive"), [...LE_E_ACEITA].sort());
});
