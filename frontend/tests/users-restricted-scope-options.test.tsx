import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { UserAccessScopeField } from "../src/modules/users/components/UserAccessScopeField";
import { UserFormModal } from "../src/modules/users/components/UserFormModal";
import { adaptUsersResponse, userRoleLabel } from "../src/modules/users/users.adapter";
import { assignableRolesFor } from "../../src/modules/core-saas/services/tenant-admin-guard";
import type { User } from "../src/modules/users/users.types";

const user: User = {
  id: "user", name: "Pessoa do pátio", email: "pessoa@example.invalid", roles: ["legacy_unit_manager"],
  branchIds: [], status: "active", createdAt: "2027-01-01T00:00:00Z",
};

function profileChoices(assignableRoles: readonly string[] | undefined, editing = false) {
  const html = renderToStaticMarkup(<UserFormModal user={editing ? user : null} context={{}}
    assignableRoles={assignableRoles} onClose={() => {}} onSaved={() => {}} />);
  const profiles = html.match(/<legend[^>]*>Perfis de acesso \*<\/legend>([\s\S]*?)<\/fieldset>/)?.[1] ?? "";
  return [...profiles.matchAll(/<label[^>]*>\s*<input[^>]*type="checkbox"[^>]*\/>\s*<span>([^<]+)<\/span>\s*<\/label>/g)]
    .map((match) => match[1]);
}

test("Novo e Editar usuário oferecem exatamente os perfis concedíveis pelo servidor", () => {
  const patioProfiles = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager"];
  const adminRoles = new Set<string>(assignableRolesFor(["tenant_admin"]));
  assert.ok(patioProfiles.every((role) => adminRoles.has(role)));
  assert.deepEqual(profileChoices(patioProfiles), ["Operador de pátio", "Liberação", "Supervisor de pátio", "Gestor de unidade"]);
  for (const actorRoles of [["tenant_admin"], ["platform_admin"], ["super_admin"], ["legacy_unit_manager"], ["legacy_unit_authority_manager"], ["operator"]]) {
    const allowed = assignableRolesFor(actorRoles);
    const { viewer } = adaptUsersResponse({ data: [], viewer: { wholeCompany: true, assignableRoles: allowed } });
    const expected = allowed.map(userRoleLabel).sort();
    for (const editing of [false, true]) {
      assert.deepEqual(profileChoices(viewer?.assignableRoles, editing).sort(), expected, `${actorRoles}: edição=${editing}`);
    }
  }
});

test("Sem lista do servidor o formulário não oferece concessão de perfil", () => {
  assert.deepEqual(profileChoices(undefined), []);
  assert.deepEqual(profileChoices([], true), []);
});

test("O editor restrito oferece só os vínculos que a sessão pode conceder", () => {
  const { viewer } = adaptUsersResponse({ data: [], viewer: {
    wholeCompany: false,
    assignableRoles: [],
    assignableScopeIds: { YARD: ["patio"], BRANCH: ["filial"], TEAM: ["equipe"], AUTHORITY: ["orgao"] },
  } });
  const choices = (id: string, name: string) => ({
    source: "api" as const, items: [{ id, name }, { id: `${id}-fora`, name: `${name} fora do alcance` }],
  });
  const props = {
    id: "alcance", wholeCompany: false, loadState: "loaded" as const, value: [], onChange() {},
    assignableScopeIds: viewer?.assignableScopeIds,
    optionLists: {
      YARD: choices("patio", "Pátio Central"), BRANCH: choices("filial", "Filial Central"),
      TEAM: choices("equipe", "Equipe Central"), AUTHORITY: choices("orgao", "Órgão Regional"),
    },
  };
  const edit = renderToStaticMarkup(<UserAccessScopeField {...props} />);
  assert.match(edit, /Filial Central/, "a sessão pode conceder a própria filial na edição");
  assert.match(edit, /Equipe Central/);
  assert.match(edit, /Órgão Regional/);
  assert.doesNotMatch(edit, /fora do alcance|Empresa inteira/);
  const create = renderToStaticMarkup(<UserAccessScopeField {...props} initialAccess />);
  assert.match(create, /Pátio Central/);
  assert.doesNotMatch(create, /Filial Central|Equipe Central|Órgão Regional/);
});
