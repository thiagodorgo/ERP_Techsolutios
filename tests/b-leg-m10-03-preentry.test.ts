import assert from "node:assert/strict";
import test from "node:test";

import {
  PERMISSION_CATALOG,
  PRESENTATION_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M10-03b (R4 ramo A) — a chave de pré-entrada nasce no catálogo, mas BLOQUEADA para todos os
// papéis: zero pares (papel, chave); os três administradores born-blocked não a recuperam por derivação.
test("T-03A-13: catalogo registra mobile tow intake catalog-only zero papeis e tres admins sem a chave", () => {
  assert.equal(PERMISSION_CATALOG.includes("mobile:tow:intake"), true);
  // R3: a chave NÃO é born-blocked de apresentação (essa lista é das 4 chaves de apresentação); ela é
  // catalog-only via DEFAULT_ADMIN_PERMISSIONS — fica FORA de todos os papéis, sem passar pelo born-block.
  assert.equal(PRESENTATION_ADMIN_BORN_BLOCKED.has("mobile:tow:intake"), false);

  const holders = Object.entries(ROLE_PERMISSIONS as Record<string, readonly string[]>)
    .filter(([, permissions]) => permissions.includes("mobile:tow:intake"))
    .map(([role]) => role);
  assert.deepEqual(holders, [], "nenhum papel recebe mobile:tow:intake por catálogo");

  for (const admin of ["super_admin", "platform_admin", "tenant_admin"] as const) {
    assert.equal(
      (ROLE_PERMISSIONS as Record<string, readonly string[]>)[admin].includes("mobile:tow:intake"),
      false,
      `${admin} nasce bloqueado em mobile:tow:intake`,
    );
  }
});