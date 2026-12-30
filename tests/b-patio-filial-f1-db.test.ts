import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaYardRepository, RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";
import { YardError, type YardActorContext } from "../src/modules/yard/yard.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { exigenciasDoPatio, insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-PATIO-FILIAL-OBRIGATORIA · F1 · T-03-db (CA-03) — filial de outra organização ou inexistente responde o MESMO
// 422 `invalid_branch_reference` e nada grava. Executado sob papel efêmero NOSUPERUSER NOBYPASSRLS (o superusuário
// do teste só semeia e conta).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-03-db · CA-03 · F1-db exige DATABASE_URL e banco migrado", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  const admin = createPrismaClient(connectionString);
  const tenantIds: string[] = [];
  let role: EphemeralRole | undefined;

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) {
        await admin.yard.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.yardGroup.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.financialAccount.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.auditLog.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.user.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
    } finally {
      await admin.$disconnect();
    }
  });

  test("T-03-db · CA-03 · F1-db: filial de outra organização ou inexistente dá o mesmo 422 e não grava, sob papel sem bypass", async () => {
    const fx = await createFixtures(admin);
    tenantIds.push(fx.tenantA, fx.tenantB);
    role = await createEphemeralRole(admin, connectionString);

    const attrs = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role.roleName,
    );
    assert.deepEqual(attrs, [{ rolsuper: false, rolbypassrls: false }], "papel do teste sem bypass");

    const service = new YardService(new RlsPrismaYardRepository(role.client));
    const actorA: YardActorContext = {
      tenantId: fx.tenantA,
      userId: randomUUID(),
      roles: ["manager"],
      permissions: ["yard:read", "yard:create", "yard:update"],
    };

    const counts = async () => ({
      a: await admin.yard.count({ where: { tenant_id: fx.tenantA } }),
      b: await admin.yard.count({ where: { tenant_id: fx.tenantB } }),
    });

    const body = (error: unknown) => {
      assert.ok(error instanceof YardError, `esperado YardError, veio ${String(error)}`);
      return { status: error.statusCode, code: error.code, reason: error.reason, message: error.message };
    };
    const expected = {
      status: 422,
      code: "YARD_BRANCH_INVALID",
      reason: "invalid_branch_reference",
      message: "The referenced branch does not exist for this tenant.",
    };

    // Criar com a filial de B e com id aleatório: mesmo corpo, nada gravado em A nem em B.
    const before = await counts();
    let foreign: unknown;
    let random: unknown;
    try {
      await service.create(actorA, { ...exigenciasDoPatio(), name: "Pátio com filial de B", address: "Rua", branch_id: fx.filialB });
    } catch (error) {
      foreign = error;
    }
    try {
      await service.create(actorA, { ...exigenciasDoPatio(), name: "Pátio com filial aleatória", address: "Rua", branch_id: randomUUID() });
    } catch (error) {
      random = error;
    }
    assert.deepEqual(body(foreign), expected, "filial de outra organização");
    assert.deepEqual(body(random), expected, "filial inexistente");
    assert.deepEqual(body(foreign), body(random), "corpo idêntico nos dois casos");
    assert.deepEqual(await counts(), before, "count(*) de A e de B iguais");

    // Editar pátio de A para a filial de B: mesmo 422, filial do pátio fica a de antes.
    await assert.rejects(
      () => service.update(actorA, fx.yardA, { branch_id: fx.filialB }),
      (error: unknown) => {
        assert.deepEqual(body(error), expected);
        return true;
      },
    );
    const yardAfter = await admin.yard.findUniqueOrThrow({ where: { id: fx.yardA }, select: { branch_id: true } });
    assert.equal(yardAfter.branch_id, fx.filialA, "a filial do pátio de A não mudou");

    // Editar pátio de B a partir de A: 404 uniforme (regressão).
    await assert.rejects(
      () => service.update(actorA, fx.yardB, { name: "Invasão" }),
      (error: unknown) => {
        assert.deepEqual(body(error), {
          status: 404,
          code: "YARD_NOT_FOUND",
          reason: "not_found",
          message: "Yard was not found.",
        });
        return true;
      },
    );
    const yardB = await admin.yard.findUniqueOrThrow({ where: { id: fx.yardB }, select: { name: true, branch_id: true } });
    assert.deepEqual(yardB, { name: "Pátio B", branch_id: fx.filialB });

    // Criar com a filial de A grava `branch_id` = filial de A.
    const conta = await admin.financialAccount.create({ data: { tenant_id: fx.tenantA, name: "Caixa de A" } });
    const grupo = await admin.yardGroup.create({ data: { tenant_id: fx.tenantA, name: "Grupo de A" } });
    const pessoa = await admin.user.create({ data: { tenant_id: fx.tenantA, name: "Gestão de A", email: `gestao-${randomUUID()}@example.invalid` } });
    await admin.userAccessScope.create({ data: { tenant_id: fx.tenantA, user_id: pessoa.id, scope_type: "ORGANIZATION", created_by: pessoa.id, updated_by: pessoa.id } });
    const created = await service.create({ ...actorA, userId: pessoa.id }, {
      ...exigenciasDoPatio(), financialAccountId: conta.id, yardGroupId: grupo.id, name: "Pátio novo de A", address: "Rua", branch_id: fx.filialA,
    });
    const row = await admin.yard.findUniqueOrThrow({ where: { id: created.id }, select: { tenant_id: true, branch_id: true } });
    assert.deepEqual(row, { tenant_id: fx.tenantA, branch_id: fx.filialA });
    assert.deepEqual(await counts(), { a: before.a + 1, b: before.b });

    const destino = await insertFilialSql(admin, fx.tenantA);
    const repository = new RlsPrismaYardRepository(role.client);
    const staleChange = await repository.updateYard({
      tenantId: fx.tenantA, yardId: created.id, branchId: destino, expectedBranchId: destino,
    });
    assert.equal(staleChange, undefined, "uma origem antiga não grava");
    assert.equal((await repository.findYardById(fx.tenantA, created.id))?.branchId, fx.filialA);

    const confirmedChange = await repository.updateYard({
      tenantId: fx.tenantA, yardId: created.id, branchId: destino, expectedBranchId: fx.filialA,
    });
    assert.equal(confirmedChange?.branchId, destino, "a origem atual pode ser trocada");
  });
}

// A1 da junta do #1006: o T-03-db roda sob RLS, que esconde B mesmo sem o filtro explícito `tenant_id`. Este teste
// roda o repositório SEM a camada RLS, na conexão de bypass (superusuário), e prova que o filtro do próprio
// `findBranchForYard` isola a organização: filial, setor e filial inativa de B dão o MESMO 422 que um id aleatório.
if (connectionString) {
  const bypass = createPrismaClient(connectionString);
  const tenantIds: string[] = [];
  after(async () => {
    try {
      if (tenantIds.length > 0) {
        await bypass.yard.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await bypass.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await bypass.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
    } finally {
      await bypass.$disconnect();
    }
  });

  test("T-03b-db · CA-03 · F1-db: sem RLS (conexão de bypass), findBranchForYard não lê filial de outra organização e o 422 não revela tipo nem situação", async () => {
    const fx = await createFixtures(bypass);
    tenantIds.push(fx.tenantA, fx.tenantB);
    const attrs = await bypass.$queryRawUnsafe<Array<{ bypass: boolean }>>(
      `SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(attrs, [{ bypass: true }], "a conexão do teste contorna a RLS (só o filtro do repositório isola)");

    const repository = new PrismaYardRepository(bypass);
    for (const id of [fx.filialB, fx.setorB, fx.inativaB]) {
      assert.equal(await repository.findBranchForYard(fx.tenantA, id), undefined, "filial de B invisível para A");
    }
    assert.equal((await repository.findBranchForYard(fx.tenantA, fx.filialA))?.id, fx.filialA, "controle: a filial de A é lida");

    const service = new YardService(repository);
    const actorA: YardActorContext = {
      tenantId: fx.tenantA,
      userId: randomUUID(),
      roles: ["manager"],
      permissions: ["yard:read", "yard:create", "yard:update"],
    };
    const bodyOf = async (run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        assert.ok(error instanceof YardError, `esperado YardError, veio ${String(error)}`);
        return { status: error.statusCode, code: error.code, reason: error.reason, message: error.message };
      }
      return { status: 201 };
    };
    const before = await bypass.yard.count({ where: { tenant_id: { in: [fx.tenantA, fx.tenantB] } } });
    const random = await bodyOf(() => service.create(actorA, { name: "Aleatória", address: "Rua", branch_id: randomUUID() }));
    assert.deepEqual(random, {
      status: 422,
      code: "YARD_BRANCH_INVALID",
      reason: "invalid_branch_reference",
      message: "The referenced branch does not exist for this tenant.",
    });
    for (const id of [fx.filialB, fx.setorB, fx.inativaB]) {
      assert.deepEqual(await bodyOf(() => service.create(actorA, { name: "Vaza?", address: "Rua", branch_id: id })), random, "criar: mesmo corpo do id aleatório");
      assert.deepEqual(await bodyOf(() => service.update(actorA, fx.yardA, { branch_id: id })), random, "editar: mesmo corpo do id aleatório");
    }
    assert.equal(await bypass.yard.count({ where: { tenant_id: { in: [fx.tenantA, fx.tenantB] } } }), before, "nada gravado");
    const yardA = await bypass.yard.findUniqueOrThrow({ where: { id: fx.yardA }, select: { branch_id: true } });
    assert.equal(yardA.branch_id, fx.filialA, "a filial do pátio de A não mudou");
  });
}

async function createFixtures(admin: PrismaClient) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantA = await admin.tenant.create({ data: { name: `Filial obrigatória A-${suffix}`, slug: `pfo-a-${suffix}` } });
  const tenantB = await admin.tenant.create({ data: { name: `Filial obrigatória B-${suffix}`, slug: `pfo-b-${suffix}` } });
  const filialA = await insertFilialSql(admin, tenantA.id);
  const filialB = await insertFilialSql(admin, tenantB.id);
  // Em B, um Setor e uma Filial inativa: a leitura de A não pode revelar o tipo nem a situação deles.
  const setorB = await insertFilialSql(admin, tenantB.id, { kind: "SETOR" });
  const inativaB = await insertFilialSql(admin, tenantB.id, { status: "inactive" });
  // Em A também um Setor e uma Filial inativa (o plano pede as duas na semente; o tipo/situação é coberto no T-04).
  await insertFilialSql(admin, tenantA.id, { kind: "SETOR" });
  await insertFilialSql(admin, tenantA.id, { status: "inactive" });
  const yardA = await admin.yard.create({
    data: { tenant_id: tenantA.id, branch_id: filialA, name: "Pátio A", address: "Endereço sintético" },
  });
  const yardB = await admin.yard.create({
    data: { tenant_id: tenantB.id, branch_id: filialB, name: "Pátio B", address: "Endereço sintético" },
  });
  return { tenantA: tenantA.id, tenantB: tenantB.id, filialA, filialB, setorB, inativaB, yardA: yardA.id, yardB: yardB.id };
}
