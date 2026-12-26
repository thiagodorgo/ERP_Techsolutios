import "dotenv/config";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-10 (A1) — no Prisma, o filtro "Pátios sem dado fiscal" (missing_fiscal) e a busca
// (search) compõem-se por AND. Antes do conserto, buildYardWhere espalhava duas chaves `OR` no
// mesmo objeto: quando havia busca, o OR da busca sobrescrevia o OR do fiscal e o filtro
// desaparecia. Este teste exercita o PrismaYardRepository REAL contra o Postgres.
// -----------------------------------------------------------------------------------------------

const rawConnection = process.env.DATABASE_URL;

if (!rawConnection) {
  test("B-LEG-M01-10 · A1: Prisma combina missing_fiscal + busca", {
    skip: "Defina DATABASE_URL para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const tenantIdsToCleanup: string[] = [];

  after(async () => {
    const { prisma } = await import("../src/database/prisma.js");
    try {
      for (const tenantId of tenantIdsToCleanup) {
        await prisma.yard.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.branch.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("B-LEG-M01-10 · A1: missing_fiscal + busca filtram juntos (AND)", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const { PrismaYardRepository } = await import("../src/modules/yard/yard-prisma.repository.js");

    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `A1 Yard ${suffix}`, slug: `a1-yard-${suffix}`, status: "active", modules: [] },
    });
    tenantIdsToCleanup.push(tenant.id);

    const branchId = await insertFilialSql(prisma, tenant.id);
    const base = { tenant_id: tenant.id, branch_id: branchId, timezone: "America/Sao_Paulo", active: true };
    await prisma.yard.create({
      data: { ...base, name: "ALVO Completo", address: "Rua Um", document: "11222333000181", city_ibge_code: "3550308", bank_code: "237", bank_agency: "1234", bank_account: "123456" },
    });
    await prisma.yard.create({
      data: { ...base, name: "ALVO Incompleto", address: "Rua Dois", document: null, city_ibge_code: null, bank_code: null, bank_agency: null, bank_account: null },
    });
    await prisma.yard.create({
      data: { ...base, name: "Fora da Busca", address: "Rua Três", document: null, city_ibge_code: null, bank_code: null, bank_agency: null, bank_account: null },
    });

    const repository = new PrismaYardRepository(prisma);
    const result = await repository.listYards({
      tenantId: tenant.id,
      missingFiscal: true,
      search: "ALVO",
      limit: 20,
      offset: 0,
    });

    assert.equal(result.total, 1, "só o pátio INCOMPLETO que casa com a busca deve voltar");
    assert.equal(result.items[0]?.name, "ALVO Incompleto");
  });
}