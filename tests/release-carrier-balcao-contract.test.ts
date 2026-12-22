// B-LEG-M01-06b (CA-16) — T-29: o texto do balcão ("Peça a quem cuida do cadastro de Reboques: …") só pode citar perfil que
// de fato altera Reboques. A tela é conferida contra o catálogo de permissões do servidor.
import assert from "node:assert/strict";
import test from "node:test";

import { CARRIER_HELP_PROFILES, CARRIER_HELP_TEXT } from "../frontend/src/modules/patios/release/release.adapter";
import { roleLabel } from "../frontend/src/modules/users/users.adapter";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const permissionsOf = (role: string): readonly string[] => (ROLE_PERMISSIONS as Record<string, readonly string[]>)[role] ?? [];

test("T-29 os perfis citados no balcão podem alterar reboques", () => {
  const cited = CARRIER_HELP_TEXT.replace(/^[^:]*: /, "").replace(/\.$/, "").split(/, | ou /);
  assert.deepEqual(cited, CARRIER_HELP_PROFILES.map((profile) => profile.label), "o texto cita exatamente os perfis conferidos aqui");
  assert.ok(cited.length >= 3);
  for (const { role, label } of CARRIER_HELP_PROFILES) {
    assert.ok(permissionsOf(role).includes("provider_vehicles:update"), `${label} não altera reboques`);
    assert.ok(permissionsOf(role).includes("provider_vehicles:read"), `${label} não consulta reboques`);
    // Perfil de pátio aparece com o nome que a pessoa vê em Usuários.
    if (role.startsWith("legacy_")) assert.equal(label, roleLabel(role).toLocaleLowerCase("pt-BR"));
  }
  // Quem atende o balcão sem essa permissão não pode ler o próprio perfil no texto.
  for (const role of ["legacy_release_operator", "legacy_yard_operator", "manager"]) {
    assert.equal(permissionsOf(role).includes("provider_vehicles:update"), false, role);
    assert.equal(cited.includes(roleLabel(role).toLocaleLowerCase("pt-BR")), false, role);
  }
});
