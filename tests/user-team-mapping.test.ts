import assert from "node:assert/strict";
import test from "node:test";

// B-LEG-M12-09 — o usuário carrega a equipe/departamento no DTO (lista e detalhe).
// Prova o mapeamento do caminho Prisma (mapUserFromPrisma), sem banco: a função é pura.
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/erp_techsolutions?schema=public";

test("mapUserFromPrisma mapeia team_memberships para teams (id, nome, tipo)", async () => {
  const { mapUserFromPrisma } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");

  const user = {
    id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "22222222-2222-4222-8222-222222222222",
    name: "Técnico A",
    email: "tecnico-a@example.com",
    status: "active",
    created_at: new Date("2026-11-01T12:00:00.000Z"),
    updated_at: new Date("2026-11-01T12:00:00.000Z"),
    branch_id: null,
    role_assignments: [{ branch_id: null, role: { key: "field_technician" } }],
    team_memberships: [
      { team: { id: "33333333-3333-4333-8333-333333333333", name: "Operações", type: "administrative" } },
    ],
  };

  const mapped = mapUserFromPrisma(user as Parameters<typeof mapUserFromPrisma>[0]);

  assert.deepEqual(mapped.teams, [
    { id: "33333333-3333-4333-8333-333333333333", name: "Operações", type: "administrative" },
  ]);
});

test("mapUserFromPrisma sem team_memberships mapeia teams vazio", async () => {
  const { mapUserFromPrisma } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");

  const user = {
    id: "44444444-4444-4444-8444-444444444444",
    tenant_id: "55555555-5555-4555-8555-555555555555",
    name: "Técnico B",
    email: "tecnico-b@example.com",
    status: "active",
    created_at: new Date("2026-11-01T12:00:00.000Z"),
    updated_at: new Date("2026-11-01T12:00:00.000Z"),
    branch_id: null,
    role_assignments: [],
    team_memberships: [],
  };

  const mapped = mapUserFromPrisma(user as Parameters<typeof mapUserFromPrisma>[0]);

  assert.deepEqual(mapped.teams, []);
});