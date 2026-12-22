// B-FECHA-CADASTROS-USUARIO · F1 — a rota PATCH /teams/:teamId devolve o 409 `team_in_access_scope` do repositório
// Prisma, sem banco: o cliente dublado conta os passos. A prova com PostgreSQL está em b-fecha-cadusu-scope-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { PrismaTeamRepository } from "../src/modules/teams/team-prisma.repository.js";
import { createTeamRouter } from "../src/modules/teams/team.routes.js";
import { TeamService } from "../src/modules/teams/team.service.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

async function patchTeam(scopesOfTeam: number, body: Record<string, unknown>) {
  const now = new Date();
  const tenantId = randomUUID();
  const record = {
    id: randomUUID(), tenant_id: tenantId, name: "Equipe", type: "operational", leader_user_id: null, status: "active",
    notes: null, is_active: true, created_by: null, updated_by: null, created_at: now, updated_at: now,
  };
  const steps: string[] = [];
  const client = {
    $queryRaw: async (query: TemplateStringsArray) => {
      steps.push(query.join("?").includes("FOR UPDATE") ? "trava" : "leitura");
      return [];
    },
    userAccessScope: {
      count: async ({ where }: { where: unknown }) => {
        steps.push("conta");
        assert.deepEqual(where, { tenant_id: tenantId, team_id: record.id, scope_type: "TEAM" });
        return scopesOfTeam;
      },
    },
    teamMember: { count: async () => 0 },
    team: {
      findFirst: async () => ({ ...record, members: [] }),
      updateManyAndReturn: async ({ data }: { data: Record<string, unknown> }) => {
        steps.push("grava");
        return [{ ...record, ...data }];
      },
    },
  };
  const app = express();
  app.use(express.json());
  app.use(createTeamRouter(async () => new TeamService(new PrismaTeamRepository(client as never))));
  const server = app.listen(0, "127.0.0.1");
  try {
    const response = await fetch(`${await getBaseUrl(server)}/teams/${record.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "manager" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any, steps };
  } finally {
    await closeServer(server);
  }
}

test("PATCH para departamento com a equipe em escopo → 409 team_in_access_scope, sem gravar", async () => {
  const recusado = await patchTeam(1, { type: "administrative" });
  assert.equal(recusado.status, 409, JSON.stringify(recusado.body));
  assert.equal(recusado.body.error.code, "TEAM_CONFLICT");
  assert.equal(recusado.body.error.reason, "team_in_access_scope");
  assert.deepEqual(recusado.steps, ["trava", "conta"], "trava a equipe antes de contar, e não grava");
});

test("PATCH para departamento sem escopo → 200; PATCH sem troca para departamento não trava nem conta", async () => {
  const aceito = await patchTeam(0, { type: "administrative" });
  assert.equal(aceito.status, 200, JSON.stringify(aceito.body));
  assert.equal(aceito.body.data.type, "administrative");
  assert.deepEqual(aceito.steps, ["trava", "conta", "grava"]);

  for (const body of [{ status: "archived" }, { type: "operational" }]) {
    const igual = await patchTeam(1, body);
    assert.equal(igual.status, 200, JSON.stringify(igual.body));
    assert.deepEqual(igual.steps, ["grava"]);
  }
});
