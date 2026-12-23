import assert from "node:assert/strict";
import test from "node:test";

import { filterUsersWithoutTeam } from "../src/modules/registry/teams/teams.adapter";

test("teams adapter filtra a população correta de usuários sem equipe", () => {
  const users = [
    { id: "u1", name: "Com equipe", email: null, roles: [], status: "active", teams: [{ id: "t1", name: "Equipe", type: "operational" }] },
    { id: "u2", name: "Sem equipe", email: null, roles: [], status: "active", teams: [] },
  ];

  assert.deepEqual(filterUsersWithoutTeam(users).map((user) => user.id), ["u2"]);
});
