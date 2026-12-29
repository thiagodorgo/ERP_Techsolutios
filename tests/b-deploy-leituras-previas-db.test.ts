import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  queryPatioSemFilial,
  readFrotaFechada,
  readPatioSemFilial,
  readSemAlcance,
} from "../scripts/deploy-leituras-previas.js";

function dbClient(): PrismaClient {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL obrigatório no job postgres");
  return createPrismaClient(process.env.DATABASE_URL);
}

test("P-DEPLOY-SEM-ALCANCE devolve só quem está ativo sem alcance gravado e sem filial", async () => {
  const db = dbClient();
  const suffix = randomUUID().slice(0, 8);
  try {
    const tenant = await db.tenant.create({ data: { name: `Leituras ${suffix}`, slug: `leituras-${suffix}` } });
    const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: "01" } });
    const semNada = await db.user.create({ data: { tenant_id: tenant.id, name: "Sem nada", email: `sn-${suffix}@x.invalid`, status: "active" } });
    const comFilial = await db.user.create({ data: { tenant_id: tenant.id, name: "Com filial", email: `cf-${suffix}@x.invalid`, status: "active", branch_id: branch.id } });
    const comAlcance = await db.user.create({ data: { tenant_id: tenant.id, name: "Com alcance", email: `ca-${suffix}@x.invalid`, status: "active" } });
    await db.user.create({ data: { tenant_id: tenant.id, name: "Inativo", email: `in-${suffix}@x.invalid`, status: "inactive" } });
    await db.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: comAlcance.id, scope_type: "ORGANIZATION", created_by: comAlcance.id, updated_by: comAlcance.id },
    });

    const resultado = await readSemAlcance(db);
    // Leitura é global (todas as organizações): medir só o recorte da organização sintética.
    const pessoas = new Set(
      resultado.linhas.filter((linha) => String(linha.organizacao) === tenant.id).map((linha) => String(linha.pessoa)),
    );
    assert.deepEqual(pessoas, new Set([semNada.id]));
    assert.ok(resultado.total >= 1);
  } finally {
    await db.$disconnect();
  }
});

test("P-DEPLOY-FROTA-FECHADA devolve só a liberação de Frota/telemetria ativa (allow, não revogada)", async () => {
  const db = dbClient();
  const suffix = randomUUID().slice(0, 8);
  try {
    const tenant = await db.tenant.create({ data: { name: `Frota ${suffix}`, slug: `frota-${suffix}` } });
    const u1 = await db.user.create({ data: { tenant_id: tenant.id, name: "Pessoa 1", email: `f1-${suffix}@x.invalid`, status: "active" } });
    const u2 = await db.user.create({ data: { tenant_id: tenant.id, name: "Pessoa 2", email: `f2-${suffix}@x.invalid`, status: "active" } });
    const frotaFuel = await ensurePermission(db as never, "screen:fleet.fuel");
    const frotaVeiculos = await ensurePermission(db as never, "screen:registry.vehicles");
    const outra = await ensurePermission(db as never, "yard:read");

    const conceder = (userId: string, permissionId: string, extra: Partial<{ effect: "allow" | "deny"; revoked: boolean }> = {}) =>
      db.userPermissionGrant.create({
        data: {
          tenant_id: tenant.id,
          user_id: userId,
          permission_id: permissionId,
          effect: extra.effect ?? "allow",
          reason: "teste sintético de subida",
          expires_at: null,
          revoked_at: extra.revoked ? new Date() : null,
          created_by: userId,
          updated_by: userId,
        },
      });

    await conceder(u1.id, frotaFuel.id);
    await conceder(u1.id, frotaVeiculos.id);
    await conceder(u1.id, outra.id); // não é Frota: não conta
    await conceder(u2.id, frotaFuel.id, { revoked: true }); // revogada: não conta
    await conceder(u2.id, frotaVeiculos.id, { effect: "deny" }); // deny: não conta

    const resultado = await readFrotaFechada(db);
    const telas = resultado.linhas
      .filter((linha) => String(linha.organizacao) === tenant.id)
      .map((linha) => `${String(linha.pessoa)}:${String(linha.tela)}`)
      .sort();
    assert.deepEqual(telas, [`${u1.id}:screen:fleet.fuel`, `${u1.id}:screen:registry.vehicles`].sort());
  } finally {
    await db.$disconnect();
  }
});

test("P-DEPLOY-PATIO-SEM-FILIAL volta vazia na base migrada e detecta o pátio sem filial no ensaio", async () => {
  const db = dbClient();
  const suffix = randomUUID().slice(0, 8);
  try {
    const tenant = await db.tenant.create({ data: { name: `Pátios ${suffix}`, slug: `patios-${suffix}` } });
    const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: "01" } });
    await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio com filial", address: "Endereço de teste" } });

    // Base migrada (branch_id já NOT NULL pela 20270110141500): a leitura sobre `yards` volta vazia.
    const limpa = await readPatioSemFilial(db);
    assert.equal(limpa.total, 0);

    // Ensaio: simular o esquema pré-migração (branch_id anulável) numa tabela temporária com a MESMA
    // consulta, provando que a leitura detecta exatamente o pátio sem filial que a migração abortaria.
    const rollback = new Error("reverter fixtures patio-sem-filial");
    const semFilialId = randomUUID();
    const comFilialId = randomUUID();
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`CREATE TEMP TABLE "leitura_yards_ensaio" ("tenant_id" UUID NOT NULL, "id" UUID NOT NULL, "branch_id" UUID, "name" TEXT NOT NULL) ON COMMIT DROP`;
        await tx.$executeRaw`INSERT INTO "leitura_yards_ensaio" ("tenant_id", "id", "branch_id", "name") VALUES (${tenant.id}::uuid, ${semFilialId}::uuid, NULL, 'Sem filial')`;
        await tx.$executeRaw`INSERT INTO "leitura_yards_ensaio" ("tenant_id", "id", "branch_id", "name") VALUES (${tenant.id}::uuid, ${comFilialId}::uuid, ${branch.id}::uuid, 'Com filial')`;
        const resultado = await queryPatioSemFilial(tx, "leitura_yards_ensaio");
        const patios = new Set(resultado.linhas.map((linha) => String(linha.patio)));
        assert.deepEqual(patios, new Set([semFilialId]));
        assert.equal(resultado.total, 1);
        throw rollback;
      }, { timeout: 30_000 }),
      (error: unknown) => error === rollback,
    );

    // A tabela temporária cai com a transação; a base real continua sem pátio sem filial.
    const depois = await readPatioSemFilial(db);
    assert.equal(depois.total, 0);
  } finally {
    await db.$disconnect();
  }
});