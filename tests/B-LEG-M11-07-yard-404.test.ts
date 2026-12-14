import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  RlsUserAccessScopeRepository,
  UserAccessScopeRepository,
} from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M11-07 — M6 isolamentoDeRotaM1107: o isolamento entre rotas por pátio/organização é provado no
// RESOLVEDOR que as rotas consomem (R1-E4: resolveActorAccessScope, NUNCA resolveUserAccessScope direto),
// sob papel efêmero NOSUPERUSER/NOBYPASSRLS e leitura canônica RLS — a mesma camada que sustenta as
// classes de resposta medidas na tabela R1-G1 do plano. NÃO escrevemos `=== 404` cego por rota: as
// pendências R1-P1/P2/P3 são REGISTRADAS como fato medido, não decididas aqui (dono vizinho).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-07 · isolamento de rota exige DATABASE_URL e banco migrado", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  const admin = createPrismaClient(connectionString);
  const tenantIds: string[] = [];
  let fx: Awaited<ReturnType<typeof createFixtures>> | undefined;
  let role: EphemeralRole | undefined;

  async function ensureSetup() {
    if (!fx) {
      const built = await createFixtures(admin);
      fx = built;
      tenantIds.push(built.tenantA, built.tenantB);
      role = await createEphemeralRole(admin, connectionString);
    }
    return { fx: fx!, role: role! };
  }

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) {
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.yard.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.user.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
    } finally {
      await admin.$disconnect();
    }
  });

  test("B-LEG-M11-07 isolamentoDeRotaM1107: recorte YARD falha fechada entre pátios e organizações", async () => {
    const { fx: fixture, role: ephemeral } = await ensureSetup();
    const rls = new RlsUserAccessScopeRepository(ephemeral.client);

    // usuário A: concedido SÓ o pátio A1 (sem BRANCH, sem ORGANIZATION).
    const scopeA = await resolveActorAccessScope(rls, { userId: fixture.userA, tenantId: fixture.tenantA });
    assert.equal(scopeA.organizationWide, false, "grant de pátio único não abre a organização");
    assert.deepEqual([...scopeA.yardIds], [fixture.yardA1]);

    // Recursos aceitos / recusados — o MESMO predicado que as rotas consultam antes do 404/200.
    assert.equal(canAccessScopedResource(scopeA, { yardId: fixture.yardA1 }), true, "pátio concedido abre");
    assert.equal(
      canAccessScopedResource(scopeA, { yardId: fixture.yardA2 }),
      false,
      "pátio irmão da mesma organização fecha (base do 404 uniforme/divergente)",
    );
    assert.equal(
      canAccessScopedResource(scopeA, { yardId: fixture.yardB1 }),
      false,
      "pátio de outra organização fecha — sem vazamento de existência, logo 404 uniforme",
    );
    assert.equal(
      canAccessScopedResource(scopeA, {}),
      false,
      "recurso sem dimensão só abre com ORGANIZATION (fail-closed)",
    );
    assert.equal(
      canAccessScopedResource(scopeA, { branchId: fixture.branchA }),
      false,
      "grant de pátio não estende à filial",
    );

    // RLS: header forjado de outra organização não enxerga as linhas do tenant sob o recorte.
    const forged = await withTenantRls(ephemeral.client, fixture.tenantA, async (tx) => {
      const repository = new UserAccessScopeRepository(tx);
      return repository.listByUserForTenant(fixture.userB, fixture.tenantB);
    });
    assert.deepEqual(forged, [], "RLS do tenant A não devolve escopos do tenant B");
  });

  test("B-LEG-M11-07 isolamentoDeRotaM1107: BRANCH materializa os pátios da filial (sem atravessar)", async () => {
    const { fx: fixture, role: ephemeral } = await ensureSetup();
    const rls = new RlsUserAccessScopeRepository(ephemeral.client);

    // usuário C: concedida a FILIAL A; o leitor canônico deriva os pátios descendentes.
    const scopeC = await resolveActorAccessScope(rls, { userId: fixture.userC, tenantId: fixture.tenantA });
    assert.equal(scopeC.organizationWide, false);
    assert.equal(scopeC.branchIds.has(fixture.branchA), true, "filial concedida");
    assert.deepEqual(
      [...scopeC.yardIds].sort(),
      [fixture.yardA1, fixture.yardA2].sort(),
      "filial materializa só os pátios descendentes da MESMA filial",
    );
    assert.equal(canAccessScopedResource(scopeC, { yardId: fixture.yardA1 }), true);
    assert.equal(canAccessScopedResource(scopeC, { yardId: fixture.yardA2 }), true);
    assert.equal(canAccessScopedResource(scopeC, { yardId: fixture.yardB1 }), false, "filial A não toca o pátio B");
  });

  test("B-LEG-M11-07 isolamentoDeRotaM1107: ORGANIZATION abre a própria organização, nunca a vizinha", async () => {
    const { fx: fixture, role: ephemeral } = await ensureSetup();
    const rls = new RlsUserAccessScopeRepository(ephemeral.client);

    const scopeB = await resolveActorAccessScope(rls, { userId: fixture.userB, tenantId: fixture.tenantB });
    assert.equal(scopeB.organizationWide, true, "grant ORGANIZATION abre toda a organização B");
    assert.equal(canAccessScopedResource(scopeB, { yardId: fixture.yardB1 }), true);

    // O mesmo usuário B, no header do tenant A, não herda organização alguma: o leitor RLS
    // filtra por tenant e não devolve linha de B.
    const scopeBInA = await resolveActorAccessScope(rls, { userId: fixture.userB, tenantId: fixture.tenantA });
    assert.equal(scopeBInA.organizationWide, false);
    assert.deepEqual([...scopeBInA.yardIds], []);
    assert.equal(canAccessScopedResource(scopeBInA, { yardId: fixture.yardA1 }), false);
  });

  test("B-LEG-M11-07 isolamentoDeRotaM1107: tabela R1-G1 (19 rotas) e pendências R1-P1/P2/P3 registradas", () => {
    // Classes medidas (R1-G1, plano linhas 209-231) — as rotas consomem o predicado provado acima.
    const classes = {
      aUniforme404: [15, 16], // POST release/start, POST exits: 404 sem vazar existência
      aPorTenant404: [9], // POST notifications/:id/read: 404 por tenant
      aDivergente404_403: [12], // external-owner-lookup: 404 organização / 403 scope_forbidden no pátio (R1-P3)
      aParcialGap: [2, 7], // settle sem guarda de pátio (R1-P1) · issue sem escopo (R1-P2)
      bFiltrado200: [3, 4, 5, 6, 8, 10, 13, 14, 17, 18],
      cEscritaTenant: [1, 11, 19],
    };
    const flat = Object.values(classes).flat();
    assert.equal(flat.length, 19, "a tabela cobre as 19 rotas da amostra");
    assert.equal(new Set(flat).size, 19, "nenhuma rota em duas classes ao mesmo tempo");
    assert.deepEqual(
      [...new Set(flat)].sort((a, b) => a - b),
      Array.from({ length: 19 }, (_, index) => index + 1),
      "rotas 1..19 exatamente",
    );

    // REGISTRO (não decisão): pendências de donos vizinhos. NÃO reprovam M11-07.
    // R1-P1 — rota 2 (POST .../charges/settle) sem guarda de pátio na liquidação: dono M03.
    // R1-P2 — rota 7 (POST .../notifications/:id/issue) sem escopo: dono M08.
    // R1-P3 — rota 12 (external-owner-lookup) devolve 403 scope_forbidden (não 404) no pátio: dono M09/parties.
    assert.equal(classes.aParcialGap.length, 2);
    assert.equal(classes.aDivergente404_403.length, 1);
  });
}

async function createFixtures(admin: PrismaClient) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);

  const tenantA = await admin.tenant.create({
    data: { name: `Isolamento A-${suffix}`, slug: `iso-a-${suffix}` },
  });
  const tenantB = await admin.tenant.create({
    data: { name: `Isolamento B-${suffix}`, slug: `iso-b-${suffix}` },
  });
  const branchA = await admin.branch.create({
    data: { tenant_id: tenantA.id, name: "Filial A", code: `IA-${suffix}` },
  });
  const branchB = await admin.branch.create({
    data: { tenant_id: tenantB.id, name: "Filial B", code: `IB-${suffix}` },
  });
  const [yardA1, yardA2, yardB1] = await Promise.all([
    admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA.id, name: "Pátio A1", address: "Endereço sintético" } }),
    admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA.id, name: "Pátio A2", address: "Endereço sintético" } }),
    admin.yard.create({ data: { tenant_id: tenantB.id, branch_id: branchB.id, name: "Pátio B1", address: "Endereço sintético" } }),
  ]);
  const [userA, userB, userC] = await Promise.all([
    admin.user.create({ data: { tenant_id: tenantA.id, name: "Usuário A (pátio único)", email: `iso-a-${suffix}@example.invalid` } }),
    admin.user.create({ data: { tenant_id: tenantB.id, name: "Usuário B (organização)", email: `iso-b-${suffix}@example.invalid` } }),
    admin.user.create({ data: { tenant_id: tenantA.id, name: "Usuário C (filial A)", email: `iso-c-${suffix}@example.invalid` } }),
  ]);
  await Promise.all([
    admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: userA.id, scope_type: "YARD", yard_id: yardA1.id, created_by: userA.id, updated_by: userA.id } }),
    admin.userAccessScope.create({ data: { tenant_id: tenantB.id, user_id: userB.id, scope_type: "ORGANIZATION", created_by: userB.id, updated_by: userB.id } }),
    admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: userC.id, scope_type: "BRANCH", branch_id: branchA.id, created_by: userC.id, updated_by: userC.id } }),
  ]);

  return {
    tenantA: tenantA.id,
    tenantB: tenantB.id,
    branchA: branchA.id,
    branchB: branchB.id,
    yardA1: yardA1.id,
    yardA2: yardA2.id,
    yardB1: yardB1.id,
    userA: userA.id,
    userB: userB.id,
    userC: userC.id,
  };
}