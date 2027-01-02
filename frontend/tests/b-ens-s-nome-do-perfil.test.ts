// Ensaio de 02/01, S7: perfil de pátio aparece com o próprio nome na escolha da organização e no menu.
import assert from "node:assert/strict";
import test from "node:test";

import { roleSubtitleFor } from "../src/layouts/appSidebarNav";
import { accessProfileName } from "../src/modules/context/access-profile-name";
import { listAvailableContexts } from "../src/modules/context/repository";
import { ACCESS_PROFILE_LABELS } from "../src/modules/users/access-profile-labels";
import { resolveFrontendRoles } from "../src/modules/auth/auth.adapter";
import { setStoredAuthSession } from "../src/modules/auth/auth.storage";
import { mockSession } from "../src/mocks/auth/context";
import { installMiniDom } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
installMiniDom();

const subtitle = (roles: string[]) => roleSubtitleFor(resolveFrontendRoles(roles), roles);

test("S7 · operador de pátio aparece como operador de pátio nos dois lugares", async (t) => {
  const roles = ["legacy_yard_operator"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: resolveFrontendRoles(roles), backendRoles: roles } });
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { tenant: { id: "org-1", name: "Organização", status: "active" }, user: { id: "p-1", roles, status: "active" } },
  ] }));
  const [context] = await listAvailableContexts();
  assert.equal(context.roleName, "Operador de pátio");
  assert.equal(subtitle(roles), "Operador de pátio");
});

test("S7 · todo perfil do cadastro tem nome, e complemento sozinho não vira nome", () => {
  for (const [role, label] of Object.entries(ACCESS_PROFILE_LABELS)) {
    assert.equal(accessProfileName([role]), role.startsWith("legacy_complement_") ? undefined : label, role);
  }
  assert.equal(accessProfileName(["legacy_complement_manage_users", "legacy_yard_operator"]), "Operador de pátio");
  assert.equal(accessProfileName(["perfil_desconhecido"]), undefined);
  assert.equal(accessProfileName([]), undefined);
});

test("S7 · perfil de pátio nunca aparece como gestor de operações; os demais ficam como estavam", () => {
  const yard = Object.keys(ACCESS_PROFILE_LABELS).filter((role) => role.startsWith("legacy_") && !role.includes("complement"));
  for (const role of yard) assert.notEqual(subtitle([role]), "Gestor de operações", role);
  assert.equal(subtitle(["manager"]), "Gestor de operações");
  assert.equal(subtitle(["operator"]), "Operador Logístico");
  assert.equal(subtitle(["field_technician"]), "Técnico de Campo");
  assert.equal(subtitle(["auditor"]), "Auditor");
});
