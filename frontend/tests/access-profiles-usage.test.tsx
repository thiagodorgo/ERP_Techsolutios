import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AccessProfilesView,
  type AccessProfilesViewModel,
} from "../src/modules/users/pages/AccessProfilesPage";
import { enrichRoles } from "../src/modules/users/useAccessProfiles";

test("Perfis de acesso usa os dois indicadores de leitura agregada", () => {
  const model: AccessProfilesViewModel = {
    state: {
      kind: "data",
      roles: enrichRoles([
        { role: "tenant_admin", permissions: ["users.manage"], adjustedUserCount: 1, userCount: 2 },
        { role: "viewer", permissions: [], adjustedUserCount: 0, userCount: 0 },
      ]),
      usage: {
        adjustedUsers: 1,
        legacyProfiles: [
          { label: "23", roles: [], status: "unmatched", accounts: 2 },
          { label: "31", roles: ["viewer"], status: "mapped", accounts: 1 },
        ],
      },
      stale: false,
      lastUpdatedAt: null,
    },
    tab: "todos",
    filter: "ajustes",
    view: "painel",
    search: "",
    expandedId: null,
    onTab() {},
    onFilter() {},
    onView() {},
    onSearch() {},
    onToggle() {},
    onRetry() {},
    onExport() {},
  };
  const adjusted = renderToStaticMarkup(<AccessProfilesView model={model} />);
  assert.doesNotMatch(adjusted, /leitura ainda indisponível/, "as duas leituras estão disponíveis");
  assert.equal((adjusted.match(/data-row-key=/g) ?? []).length, 1);
  const unmatched = renderToStaticMarkup(<AccessProfilesView model={{ ...model, view: "antigo", filter: "legado-sem-par" }} />);
  assert.match(unmatched, /Perfil antigo 23/);
  assert.doesNotMatch(unmatched, /Perfil antigo 31/);
  if (model.state.kind !== "data") throw new Error("Fixture sem dados");
  const unavailable = renderToStaticMarkup(<AccessProfilesView model={{ ...model, state: { ...model.state, usage: undefined } }} />);
  assert.equal((unavailable.match(/data-row-key=/g) ?? []).length, 2, "a ausência da leitura desliga o filtro anterior");
});

