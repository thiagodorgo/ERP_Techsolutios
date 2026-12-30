import assert from "node:assert/strict";
import test from "node:test";

import * as adapter from "../src/modules/users/users.adapter";

test("O filtro Sem segundo fator deixa de fora a situação desconhecida", () => {
  const { items } = adapter.adaptUsersResponse({ data: [
    { id: "ativo", name: "Conta ativa", status: "active", secondFactorConfigured: true },
    { id: "pendente", name: "Conta pendente", status: "active", secondFactorConfigured: false },
    { id: "desconhecido", name: "Conta sem informação", status: "active" },
  ] });
  assert.deepEqual(items.map(({ secondFactorConfigured }) => secondFactorConfigured), [true, false, undefined], "a lista preserva estado explícito e desconhecido");
  assert.deepEqual(items.filter((user) => adapter.matchesSecondFactorFilter(user, true)).map(({ id }) => id), ["pendente"]);
  assert.deepEqual(items.filter((user) => adapter.matchesSecondFactorFilter(user, false)).map(({ id }) => id), ["ativo", "pendente", "desconhecido"]);
});

