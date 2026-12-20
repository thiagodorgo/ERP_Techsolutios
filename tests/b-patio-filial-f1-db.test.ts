import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";
import { YardError, type YardActorContext } from "../src/modules/yard/yard.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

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
      await service.create(actorA, { name: "Pátio com filial de B", address: "Rua", branch_id: fx.filialB });
    } catch (error) {
      foreign = error;
    }
    try {
      await service.create(actorA, { name: "Pátio com filial aleatória", address: "Rua", branch_id: randomUUID() });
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
    const created = await service.create(actorA, { name: "Pátio novo de A", address: "Rua", branch_id: fx.filialA });
    const row = await admin.yard.findUniqueOrThrow({ where: { id: created.id }, select: { tenant_id: true, branch_id: true } });
    assert.deepEqual(row, { tenant_id: fx.tenantA, branch_id: fx.filialA });
    assert.deepEqual(await counts(), { a: before.a + 1, b: before.b });
  });
}

async function createFixtures(admin: PrismaClient) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantA = await admin.tenant.create({ data: { name: `Filial obrigatória A-${suffix}`, slug: `pfo-a-${suffix}` } });
  const tenantB = await admin.tenant.create({ data: { name: `Filial obrigatória B-${suffix}`, slug: `pfo-b-${suffix}` } });
  const filialA = await insertFilialSql(admin, tenantA.id);
  const filialB = await insertFilialSql(admin, tenantB.id);
  // Em A também um Setor e uma Filial inativa (o plano pede as duas na semente; o tipo/situação é coberto no T-04).
  await insertFilialSql(admin, tenantA.id, { kind: "SETOR" });
  await insertFilialSql(admin, tenantA.id, { status: "inactive" });
  const yardA = await admin.yard.create({
    data: { tenant_id: tenantA.id, branch_id: filialA, name: "Pátio A", address: "Endereço sintético" },
  });
  const yardB = await admin.yard.create({
    data: { tenant_id: tenantB.id, branch_id: filialB, name: "Pátio B", address: "Endereço sintético" },
  });
  return { tenantA: tenantA.id, tenantB: tenantB.id, filialA, filialB, yardA: yardA.id, yardB: yardB.id };
}
