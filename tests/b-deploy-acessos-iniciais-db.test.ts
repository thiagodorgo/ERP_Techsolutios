import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";
import { readEffectiveReachInTx } from "../src/modules/core-saas/access-scope/effective-reach.js";
import { buildInitialAccessPlan, matchesApproved } from "../src/modules/core-saas/access-scope/initial-access-batch.js";

import { collectInitialAccess, conferInitialAccess, processInitialFile, renderInitialAccess, undoInitialBatch } from "../scripts/acessos-iniciais.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import type { PrismaClient } from "@prisma/client";

// P-ADMIN-MARCADO-SEM-PATIO: o leitor efetivo e o planejamento usam os perfis gravados.
test("T-15a administrador sem linha é empresa inteira e não pode ser declarado sem pátio", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL obrigatório no job postgres");
  const client = createPrismaClient(databaseUrl);
  const rollback = new Error("reverter fixtures T-15a");
  let assertionsReached = false;
  try {
    await assert.rejects(
      client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        const suffix = randomUUID();
        const slug = `acessos-iniciais-${suffix}`;
        const tenant = await tx.tenant.create({ data: { name: "Organização de teste", slug } });
        await setTenantRlsContext(tx, tenant.id);
        const admin = await tx.user.create({
          data: { tenant_id: tenant.id, name: "Administrador de teste", email: `admin-${suffix}@example.invalid`, status: "active" },
        });
        const person = await tx.user.create({
          data: { tenant_id: tenant.id, name: "Pessoa de teste", email: `person-${suffix}@example.invalid`, status: "active" },
        });
        const role = await tx.role.create({
          data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administrador", scope: "tenant" },
        });
        await tx.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: admin.id, role_id: role.id } });

        for (const [user, isAdmin] of [[admin, true], [person, false]] as const) {
          const assignments = await tx.userRoleAssignment.findMany({
            where: { tenant_id: tenant.id, user_id: user.id }, select: { role: { select: { key: true } } },
          });
          const profiles = assignments.map((assignment) => assignment.role.key);
          const reach = await readEffectiveReachInTx(tx, { tenantId: tenant.id, userId: user.id });
          assert.equal(reach.organizationWide, isAdmin);
          const approved = { personId: user.id, reach: "SEM_PATIO" as const, yardIds: [], branchIds: [], teamIds: [] };
          const current = {
            personId: user.id, organization: reach.organizationWide, yardIds: [...reach.yardIds],
            branchIds: [...reach.branchIds], teamIds: [...reach.teamIds], authorityIds: [...reach.authorityIds],
          };
          assert.equal(matchesApproved(current, approved), !isAdmin);
          const target = { id: user.id, tenantId: tenant.id, tenantSlug: slug, active: true, hasBranch: false, profiles };
          const decision = { personId: user.id, reach: "SEM_PATIO", resources: [], reason: "decisão de teste" };
          if (isAdmin) {
            assert.throws(() => buildInitialAccessPlan([target], [decision]), /sem_patio_administrador/);
          } else {
            assert.deepEqual(buildInitialAccessPlan([target], [decision]), []);
          }
        }
        const branch = await tx.branch.create({
          data: { tenant_id: tenant.id, name: "Filial de teste", code: `F${suffix.slice(0, 8)}` },
        });
        await tx.user.update({ where: { id: person.id }, data: { branch_id: branch.id } });
        const inherited = await readEffectiveReachInTx(tx, { tenantId: tenant.id, userId: person.id });
        assert.equal(inherited.organizationWide, false);
        assert.equal(inherited.branchIds.has(branch.id), true);
        const approvedEmpty = { personId: person.id, reach: "SEM_PATIO" as const, yardIds: [], branchIds: [], teamIds: [] };
        assert.equal(matchesApproved({
          personId: person.id, organization: inherited.organizationWide, yardIds: [...inherited.yardIds],
          branchIds: [...inherited.branchIds], teamIds: [...inherited.teamIds], authorityIds: [...inherited.authorityIds],
        }, approvedEmpty), false);
        assert.throws(() => buildInitialAccessPlan(
          [{ id: person.id, tenantId: tenant.id, tenantSlug: slug, active: true, hasBranch: true, profiles: [] }],
          [{ personId: person.id, reach: "SEM_PATIO", resources: [], reason: "decisão de teste" }],
        ), /sem_patio_com_filial/);
        assertionsReached = true;
        throw rollback;
      }, { timeout: 30_000 }),
      (error: unknown) => error === rollback,
    );
    assert.equal(assertionsReached, true);
  } finally {
    await client.$disconnect();
  }
});

async function seedOrganization(db: PrismaClient, tenantIds: string[]) {
  const suffix = randomUUID();
  const org = await db.tenant.create({ data: { slug: `lote-inicial-${suffix}`, name: "Organização do lote" } });
  tenantIds.push(org.id);
  return withTenantRls(db, org.id, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id: org.id, name: "Filial", code: suffix.slice(0, 8) } });
    const otherBranch = await tx.branch.create({ data: { tenant_id: org.id, name: "Outra filial", code: `B-${suffix.slice(0, 8)}` } });
    const [yardA, yardB] = await Promise.all([
      tx.yard.create({ data: { tenant_id: org.id, branch_id: branch.id, name: "Um", address: "Endereço sintético" } }),
      tx.yard.create({ data: { tenant_id: org.id, branch_id: otherBranch.id, name: "Dois", address: "Endereço sintético" } }),
    ]);
    const [admin, restricted, empty, inherited] = await Promise.all(["admin", "restricted", "empty", "inherited"].map((key) =>
      tx.user.create({ data: {
        tenant_id: org.id, name: key, email: `${key}-${suffix}@example.invalid`, status: "active",
        branch_id: key === "inherited" ? branch.id : null,
      } })));
    const role = await tx.role.create({ data: { tenant_id: org.id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    await tx.userRoleAssignment.create({ data: { tenant_id: org.id, user_id: admin.id, role_id: role.id } });
    const team = await tx.team.create({ data: { tenant_id: org.id, name: "Equipe" } });
    const profile = await tx.jurisdictionProfile.create({
      data: { tenant_id: org.id, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT" },
    });
    // Legado: o terceiro processo antigo não tem pátio.
    const processes = await Promise.all([yardA.id, yardB.id, null].map((yardId, index) => tx.impoundProcess.create({ data: {
      tenant_id: org.id, yard_id: yardId, branch_id: index === 1 ? branch.id : null,
      profile_id: profile.id, origin_authority: "Autoridade de teste",
      status: "ACTIVE_CUSTODY", entered_at: new Date(), vehicle_plate: `ABC1D2${index}`,
      vehicle_model: "Modelo", vehicle_color: "Cinza", owner_name: "Titular sintético",
      regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
      regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
      regime_auction_edict_business_days: profile.auction_edict_business_days,
      regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
    }, select: { id: true } })));
    return { org, branch, yardA, yardB, admin, restricted, empty, inherited, team, processes };
  });
}

async function clearOrganization(db: PrismaClient, tenantId: string) {
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
    await tx.role.deleteMany({ where: { tenant_id: tenantId } });
    await tx.user.deleteMany({ where: { tenant_id: tenantId } });
    await tx.team.deleteMany({ where: { tenant_id: tenantId } });
    await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
    await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
    await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
    await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
    await tx.tenant.delete({ where: { id: tenantId } });
  });
}

const fileFromRows = (tenantId: string, rows: readonly string[]) => {
  const bytes = Buffer.from("organizacao;pessoa;perfis;alcance;recursos;motivo;proposta;avisos\n" + rows.join("\n") + "\n");
  return { tenantId, bytes, resumo: createHash("sha256").update(bytes).digest("hex") };
};

function approvedFile(org: Awaited<ReturnType<typeof seedOrganization>>, restrictedYard = org.yardB.id, inheritedDecision = "RESTRITO") {
  const tenantId = org.org.id;
  return fileFromRows(tenantId, [
    `${tenantId};${org.admin.id};tenant_admin;ORGANIZACAO;;empresa inteira;;`,
    `${tenantId};${org.restricted.id};;RESTRITO;YARD:${restrictedYard},TEAM:${org.team.id};;;`,
    `${tenantId};${org.empty.id};;SEM_PATIO;;sem operação;;`,
    `${tenantId};${org.inherited.id};;${inheritedDecision};${inheritedDecision === "RESTRITO" ? `BRANCH:${org.branch.id}` : ""};decisão explícita;;`,
  ]);
}

test("F1 lote operacional no PostgreSQL sob papel de runtime", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL obrigatório no job postgres");
  const db = createPrismaClient(url);
  const tenantIds: string[] = [];
  const role = await createEphemeralRole(db, url);
  try {
    const targetDb = decodeURIComponent(new URL(url).pathname.slice(1));
    const a = await seedOrganization(db, tenantIds);
    const b = await seedOrganization(db, tenantIds);
    const client = role.client;
    const targetA = { banco: targetDb, organizacaoEsperada: a.org.id };
    const targetB = { banco: targetDb, organizacaoEsperada: b.org.id };
    const fileA = approvedFile(a);
    const fileB = approvedFile(b);
    const approvalA = { operatorId: a.admin.id, authorization: "Aprovação sintética do lote de teste" };
    const approvalB = { ...approvalA, operatorId: b.admin.id };
    const count = (tenantId: string) => withTenantRls(client, tenantId, async (tx) => ({
      scope: await tx.userAccessScope.count({ where: { tenant_id: tenantId } }),
      audit: await tx.auditLog.count({ where: { tenant_id: tenantId, action: "user_access_scope.initial_batch" } }),
    }));

    await t.test("T-13 papel de runtime mede pessoas das duas organizações", async () => {
      const [posture] = await client.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
      const report = await conferInitialAccess(client, targetA, []);
      assert.equal(report.code, 1);
      assert.ok(report.divergentPeople.includes(a.restricted.id));
      assert.ok(report.divergentPeople.includes(b.restricted.id));
      const listing = await collectInitialAccess(client, targetA);
      assert.ok(listing.lines.some((line) => line.pessoa === a.restricted.id && line.organizacao === a.org.id && line.alcance === ""));
      assert.ok(listing.lines.some((line) => line.pessoa === b.restricted.id && line.organizacao === b.org.id && line.alcance === ""));
      assert.ok(listing.lines.some((line) => line.pessoa === a.inherited.id && line.proposta === `YARD:${a.yardA.id}`));
    });

    await t.test("T-04 organização, operador ou recurso alheio são recusados antes de gravar", async () => {
      await assert.rejects(processInitialFile(client, targetA, fileB, approvalA), /organizacao_invalida/);
      await assert.rejects(processInitialFile(client, targetA, fileA, approvalB), /operador_nao_e_administrador_ativo/);
      await assert.rejects(processInitialFile(client, targetA, approvedFile(a, b.yardB.id), approvalA), /recurso_fora_da_organizacao/);
      assert.deepEqual(await count(a.org.id), { scope: 0, audit: 0 });
      assert.deepEqual(await count(b.org.id), { scope: 0, audit: 0 });
    });

    for (const [reach, reason] of [["ORGANIZACAO", "empresa inteira"], ["SEM_PATIO", "sem operação"]]) {
      await t.test(`T-04b mostrar e gravar recusam recurso inválido em ${reach}`, async () => {
        const bytes = Buffer.from(fileA.bytes.toString("utf8").replace(
          `${reach};;${reason}`, `${reach};YARD:${b.yardB.id};${reason}`,
        ));
        const file = { ...fileA, bytes, resumo: createHash("sha256").update(bytes).digest("hex") };
        try {
          await assert.rejects(renderInitialAccess(client, targetA, bytes), /recurso_fora_da_organizacao/);
          await assert.rejects(processInitialFile(client, targetA, file, approvalA), /recurso_fora_da_organizacao/);
          assert.deepEqual(await count(a.org.id), { scope: 0, audit: 0 });
        } finally {
          await withTenantRls(client, a.org.id, async (tx) => {
            await tx.userAccessScope.deleteMany({ where: { tenant_id: a.org.id } });
            await tx.auditLog.deleteMany({ where: { tenant_id: a.org.id } });
          });
        }
      });
    }

    await t.test("T-15 quem herda pátio da filial não pode receber SEM_PATIO", async () => {
      await assert.rejects(processInitialFile(client, targetA, approvedFile(a, a.yardB.id, "SEM_PATIO"), approvalA), /sem_patio_com_filial/);
      assert.deepEqual(await count(a.org.id), { scope: 0, audit: 0 });
    });

    await t.test("T-03 a simulação não grava, e gravação exige resumo e autorização", async () => {
      const preview = await processInitialFile(client, targetA, fileA);
      assert.ok("linhasPrevistas" in preview);
      assert.equal(preview.linhasPrevistas, 4);
      const adminPreview = preview.depois.find(({ personId }) => personId === a.admin.id);
      const inheritedPreview = preview.depois.find(({ personId }) => personId === a.inherited.id);
      assert.deepEqual(adminPreview?.yardIds, [a.yardA.id, a.yardB.id].sort());
      assert.equal(adminPreview?.processos, 3);
      assert.equal(inheritedPreview?.processos, 1);
      assert.equal(inheritedPreview?.processosDoSetorEmOutrosPatiosForaDoAlcance, 1);
      await assert.rejects(processInitialFile(client, targetA, { ...fileA, resumo: fileB.resumo }, approvalA), /resumo_invalido/);
      await assert.rejects(processInitialFile(client, targetA, fileA, { ...approvalA, authorization: " " }), /autorizacao/);
      assert.deepEqual(await count(a.org.id), { scope: 0, audit: 0 });
    });

    await t.test("T-17 a versão para ler traz os quatro grupos, nomes e resumo", async () => {
      const view = await renderInitialAccess(client, targetA, fileA.bytes);
      assert.deepEqual(Object.keys(view), ["Vê estes pátios", "Vê a empresa inteira", "Fica sem pátio nenhum", "Sem decisão ainda", "SHA-256"]);
      assert.equal(view["SHA-256"], fileA.resumo);
      assert.match(JSON.stringify(view["Vê estes pátios"]), /restricted.*Dois.*Equipe/);
    });

    await t.test("F1 mantém o último administrador com alcance da empresa inteira", async () => {
      const bytes = fileA.bytes.toString("utf8").replace("ORGANIZACAO;;empresa inteira", `RESTRITO;YARD:${a.yardA.id};pátio`);
      const file = { ...fileA, bytes: Buffer.from(bytes), resumo: createHash("sha256").update(bytes).digest("hex") };
      await assert.rejects(processInitialFile(client, targetA, file, approvalA), { code: "CONFLICT", reason: "last_org_wide_admin" });
      assert.deepEqual(await count(a.org.id), { scope: 0, audit: 0 });
    });

    await t.test("T-03 se a auditoria falhar após a criação do escopo, nada do lote persiste", async () => {
      const refused = new Error("falha de auditoria de teste");
      const failing = client.$extends({ query: { auditLog: { create() { throw refused; } } } });
      await assert.rejects(processInitialFile(failing as unknown as PrismaClient, targetA, fileA, approvalA), (error) => error === refused);
      assert.deepEqual(await count(a.org.id), { scope: 0, audit: 0 });
    });

    const first = await processInitialFile(client, targetA, fileA, approvalA);
    const second = await processInitialFile(client, targetB, fileB, approvalB);
    assert.ok("lote" in first && first.lote);
    assert.ok("lote" in second && second.lote);
    const batchId = first.lote;
    const secondBatchId = second.lote;
    await t.test("T-02 depois do lote cada pessoa alcança o que a lista diz", async () => {
      await withTenantRls(client, a.org.id, async (tx) => {
        const read = (userId: string) => readEffectiveReachInTx(tx, { tenantId: a.org.id, userId });
        assert.deepEqual([...(await read(a.restricted.id)).yardIds], [a.yardB.id]);
        assert.deepEqual([...(await read(a.restricted.id)).teamIds], [a.team.id]);
        assert.deepEqual([...(await read(a.inherited.id)).yardIds], [a.yardA.id]);
        assert.equal((await read(a.admin.id)).organizationWide, true);
        assert.equal((await read(a.empty.id)).organizationWide, false);
        assert.equal((await read(a.empty.id)).yardIds.size, 0);
        const audit = await tx.auditLog.findMany({ where: { tenant_id: a.org.id, action: "user_access_scope.initial_batch" } });
        const scopes = await tx.userAccessScope.findMany({ where: { tenant_id: a.org.id } });
        assert.equal(audit.length, 4);
        for (const scope of scopes) {
          const entry = audit.find((row) => row.entity_id === scope.id);
          assert.equal(entry?.actor_user_id, a.admin.id);
          assert.deepEqual(entry?.metadata, {
            batchId, userId: scope.user_id, scopeType: scope.scope_type,
            authorizationRef: `sha256:${createHash("sha256").update(approvalA.authorization).digest("hex")}`,
            fileDigest: fileA.resumo,
          });
        }
      });
      const scopes = new RlsUserAccessScopeRepository(client);
      const yards = new YardService(new RlsPrismaYardRepository(client), scopes);
      const processes = new ImpoundService(new RlsPrismaImpoundRepository(client), undefined, scopes);
      for (const [userId, yardIds, processIds] of [
        [a.admin.id, [a.yardA.id, a.yardB.id], a.processes.map(({ id }) => id)],
        [a.restricted.id, [a.yardB.id], [a.processes[1].id]],
        [a.inherited.id, [a.yardA.id], [a.processes[0].id]],
        [a.empty.id, [], []],
      ] as const) {
        const actor = { tenantId: a.org.id, userId, roles: [], permissions: [] };
        const [visibleYards, visibleProcesses] = await Promise.all([yards.list(actor, {}), processes.list(actor, {})]);
        assert.deepEqual(visibleYards.items.map(({ id }) => id).sort(), [...yardIds].sort());
        assert.deepEqual(visibleProcesses.items.map(({ id }) => id).sort(), [...processIds].sort());
      }
      assert.deepEqual(await count(b.org.id), { scope: 4, audit: 4 });
    });

    await t.test("T-03 repetir não muda linhas; alcance existente diferente recusa", async () => {
      assert.deepEqual(await processInitialFile(client, targetA, fileA, approvalA), { lote: null, gravadas: 0 });
      await assert.rejects(processInitialFile(client, targetA, approvedFile(a, a.yardA.id), approvalA), /alcance_existente_diferente/);
      assert.deepEqual(await count(a.org.id), { scope: 4, audit: 4 });
    });

    await t.test("T-05/T-16 diverge com lista faltante ou pátio diferente; banco errado recusa", async () => {
      await assert.rejects(conferInitialAccess(client, { ...targetA, banco: targetDb + "-errado" }, [fileA, fileB]), /banco_nao_confirmado/);
      const missing = await conferInitialAccess(client, targetA, [fileA]);
      assert.equal(missing.code, 1);
      assert.ok(missing.missingOrganizations.includes(b.org.id));
      const exact = await conferInitialAccess(client, targetA, [fileA, fileB]);
      assert.deepEqual(exact.divergentPeople, []);
      if (exact.missingOrganizations.length === 0) assert.equal(exact.code, 0);
      const swapped = await conferInitialAccess(client, targetA, [approvedFile(a, a.yardA.id), fileB]);
      assert.equal(swapped.code, 1);
      assert.deepEqual(swapped.divergentPeople, [a.restricted.id]);
    });

    await t.test("T-06 desfazer apaga só linhas auditadas do lote que ainda existem", async () => {
      const replacement = await withTenantRls(client, a.org.id, async (tx) => {
        await tx.userAccessScope.deleteMany({ where: { tenant_id: a.org.id, user_id: a.inherited.id, scope_type: "BRANCH" } });
        return tx.userAccessScope.create({ data: {
          tenant_id: a.org.id, user_id: a.inherited.id, scope_type: "YARD", yard_id: a.yardA.id,
          created_by: a.admin.id, updated_by: a.admin.id,
        } });
      });
      const req = { tenantId: a.org.id, operatorId: a.admin.id, batchId };
      assert.deepEqual(await undoInitialBatch(client, targetA, req), { removidas: 3 });
      assert.deepEqual(await undoInitialBatch(client, targetA, req), { removidas: 0 });
      await withTenantRls(client, a.org.id, async (tx) => {
        const remaining = await tx.userAccessScope.findMany({ where: { tenant_id: a.org.id } });
        assert.deepEqual(remaining.map(({ id }) => id), [replacement.id]);
        const audit = await tx.auditLog.findMany({
          where: { tenant_id: a.org.id, action: "user_access_scope.initial_batch_undo" },
        });
        assert.equal(audit.length, 1);
        assert.equal(audit[0].actor_user_id, a.admin.id);
        assert.equal(audit[0].entity_id, batchId);
        const original = await tx.auditLog.findFirstOrThrow({
          where: { tenant_id: a.org.id, action: "user_access_scope.initial_batch" },
          orderBy: { created_at: "desc" },
        });
        assert.ok(audit[0].created_at >= original.created_at);
        assert.deepEqual(audit[0].metadata, {
          batchId,
          authorizationRef: `sha256:${createHash("sha256").update(approvalA.authorization).digest("hex")}`,
          fileDigest: fileA.resumo,
          peopleCount: 2,
        });
      });
      assert.deepEqual(await count(b.org.id), { scope: 4, audit: 4 });
    });

    await t.test("T-06a falha na trilha da reversão preserva o lote inteiro", async () => {
      const req = { tenantId: b.org.id, operatorId: b.admin.id, batchId: secondBatchId };
      const snapshot = () => withTenantRls(client, b.org.id, async (tx) => ({
        scopes: await tx.userAccessScope.findMany({ where: { tenant_id: b.org.id }, orderBy: { id: "asc" } }),
        audit: await tx.auditLog.findMany({ where: { tenant_id: b.org.id }, orderBy: { id: "asc" } }),
      }));
      const before = await snapshot();
      const refused = new Error("falha de auditoria de reversão de teste");
      const failing = client.$extends({ query: { auditLog: { create() { throw refused; } } } });
      await assert.rejects(undoInitialBatch(failing as unknown as PrismaClient, targetB, req), (error) => error === refused);
      assert.deepEqual(await snapshot(), before);
    });
  } finally {
    try {
      for (const tenantId of tenantIds) await clearOrganization(db, tenantId);
    } finally {
      await role.drop();
      await db.$disconnect();
    }
  }
});