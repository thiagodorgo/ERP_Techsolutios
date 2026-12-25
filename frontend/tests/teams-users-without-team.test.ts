import assert from "node:assert/strict";
import test from "node:test";

import { filterUsersWithoutTeam } from "../src/modules/registry/teams/teams.adapter";

test("teams adapter filtra a população correta de usuários sem equipe", () => {
  // B-USUARIOS-POR-PATIO F2 — a fonte virou GET /users/options: só id, nome, situação e "tem equipe" atravessam.
  const users = [
    { id: "u1", name: "Com equipe", active: true, hasTeam: true },
    { id: "u2", name: "Sem equipe", active: true, hasTeam: false },
    { id: "u3", name: "Inativo sem equipe", active: false, hasTeam: false },
  ];

  assert.deepEqual(filterUsersWithoutTeam(users).map((user) => user.id), ["u2", "u3"]);
});
