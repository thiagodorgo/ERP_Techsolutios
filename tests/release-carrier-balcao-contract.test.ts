// B-LEG-M01-06b (CA-16) — T-29: o texto do balcão ("Peça a quem cuida do cadastro de Reboques: …") só pode citar perfil que
// de fato altera Reboques. A tela é conferida contra o catálogo de permissões do servidor.
import assert from "node:assert/strict";
import test from "node:test";

import { CARRIER_HELP_PROFILES, CARRIER_HELP_TEXT } from "../frontend/src/modules/patios/release/release.adapter";
import { roleLabel } from "../frontend/src/modules/users/users.adapter";
import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";
import { ROLE_PERMISSIONS, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { SCREEN_PERMISSION_KEYS } from "../src/modules/navigation/screen-access.registry.js";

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
  for (const role of ["legacy_release_operator", "legacy_yard_operator"]) {
    assert.equal(permissionsOf(role).includes("provider_vehicles:update"), false, role);
    assert.equal(cited.includes(roleLabel(role).toLocaleLowerCase("pt-BR")), false, role);
  }
  assert.equal(permissionsOf("manager").includes("provider_vehicles:update"), true, "D-DONO-0101: Gestor altera Reboques");
});

// DEPENDE do bloco B-GRV-TELA-OPERACAO-PATIO: hoje o servidor só liga a liberação a /patios/liberacoes, e o painel mora na
// ficha e no mapa. Este teste fica VERMELHO até aquele bloco entrar; está sem skip de propósito e declarado no corpo do PR.
test("T-29 perfil de pátio: cada chamada do painel passa no servidor com o caminho real da página", async () => {
  const process = "/impound-processes/:processId";
  const calls: readonly (readonly [string, string, Permission])[] = [
    ["GET", `${process}/release`, "impound:read"],
    ["GET", `${process}/release/term`, "impound:read"],
    ["GET", `${process}/release/carrier-check`, "release:process"],
    ["POST", `${process}/release/transport`, "release:process"],
    ["POST", `${process}/release/recipient`, "release:process"],
    ["POST", `${process}/release/checks`, "release:process"],
    ["POST", `${process}/release/start`, "impound:transition"],
    ["POST", `${process}/release/consume`, "impound:transition"],
    ["POST", `${process}/release/for-repair/start`, "impound:transition"],
    ["POST", `${process}/release/for-repair/return`, "impound:transition"],
    ["POST", `${process}/charges/settle`, "charging:settle"],
    ["GET", "/provider-vehicles", "provider_vehicles:read"],
    ["PATCH", "/provider-vehicles/:providerVehicleId", "provider_vehicles:update"],
  ];
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const role = "legacy_yard_supervisor";
  const refused: string[] = [];
  for (const page of [`/patios/processos/${id}`, `/patios/patios/${id}`]) {
    for (const [method, path, permission] of calls) {
      assert.ok(permissionsOf(role).includes(permission), `${role} sem ${permission}`);
      let reason = "";
      const request = {
        method,
        baseUrl: "/api/v1",
        path,
        route: { path },
        headers: {},
        header: (name: string) => (name === "x-screen-path" ? page : undefined),
        // Todas as chaves de tela concedidas: o que se mede é só o par tela × operação.
        tenantContext: { tenantId: "org-1", roles: [role], permissions: [...permissionsOf(role), ...SCREEN_PERMISSION_KEYS] },
      };
      const response = { status: () => response, json: (body: { error: { reason: string } }) => void (reason = body.error.reason) };
      await requirePermission(permission)(request as never, response as never, () => undefined);
      if (reason) refused.push(`${page.replace(id, ":id")} · ${method} ${path} · ${reason}`);
    }
  }
  assert.deepEqual(refused, []);
});
