import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { UserAccessScopeField } from "../src/modules/users/components/UserAccessScopeField";
import { adaptUsersResponse } from "../src/modules/users/users.adapter";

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

