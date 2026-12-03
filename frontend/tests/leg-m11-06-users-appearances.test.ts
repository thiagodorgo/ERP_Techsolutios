import assert from "node:assert/strict";
import test from "node:test";

import { APPEARANCE_SCREENS } from "../src/modules/appearance/appearance.registry";
import { buildUsersAppearanceModel } from "../src/modules/users/users.appearance";
import { USER_ROLE_OPTIONS } from "../src/modules/users/users.adapter";
import type { User } from "../src/modules/users/users.types";

const USERS: readonly User[] = [
  {
    id: "usr-admin",
    name: "Admin Exemplo",
    email: "admin@example.invalid",
    roles: ["tenant_admin", "manager"],
    branchIds: ["branch-a"],
    teams: [{ id: "team-a", name: "Equipe A", type: "administrative" }],
    status: "active",
    createdAt: "2026-11-20T10:00:00.000Z",
  },
  {
    id: "usr-tech",
    name: "Técnico Exemplo",
    email: "tech@example.invalid",
    roles: ["field_technician"],
    branchIds: ["branch-a"],
    status: "inactive",
    createdAt: "2026-09-01T10:00:00.000Z",
  },
];

test("B-LEG-M11-06: Usuários registra as três aparências aprovadas no seletor pessoal", () => {
  const screen = APPEARANCE_SCREENS.find((candidate) => candidate.key === "usuarios");
  assert.ok(screen);
  assert.equal(screen.label, "Usuários");
  assert.deepEqual(screen.options.map((option) => option.value), ["A", "B", "C"]);
  assert.deepEqual(screen.options.map((option) => option.label), ["Padrão fiel com BI", "Analítica", "Saúde do acesso"]);
});

test("B-LEG-M11-06: modelo analítico deriva somente os usuários recebidos", () => {
  const model = buildUsersAppearanceModel(USERS, new Date("2026-12-03T12:00:00.000Z"));

  assert.deepEqual(model.statuses, { active: 1, inactive: 1, invited: 0 });
  assert.equal(model.multipleProfiles, 1);
  assert.equal(model.withoutTeam, 1);
  assert.equal(model.createdLast30Days, 1);
  assert.equal(model.needsReview, 1);
  assert.deepEqual(model.profiles, [
    { key: "tenant_admin", label: "Administrador", count: 1 },
    { key: "manager", label: "Gestor Operacional", count: 1 },
    { key: "field_technician", label: "Técnico de Campo", count: 1 },
  ]);
});

test("B-LEG-M11-06: formulário oferece os nove perfis canônicos atribuíveis", () => {
  assert.equal(USER_ROLE_OPTIONS.length, 9);
  assert.ok(USER_ROLE_OPTIONS.some((option) => option.value === "field_technician" && option.label === "Técnico de Campo"));
  assert.ok(USER_ROLE_OPTIONS.some((option) => option.value === "inventory" && option.label === "Estoque"));
  assert.ok(USER_ROLE_OPTIONS.every((option) => !["platform_admin", "super_admin"].includes(option.value)));
});
