import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../../src/database/pg-connection.js";
import { RlsPrismaPartyRepository } from "../../src/modules/parties/party-prisma.repository.js";

const databaseUrl = process.env.DATABASE_URL;

test("o cadastro Prisma conta e pagina apenas o mês UTC escolhido", { skip: !databaseUrl }, async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const id = randomUUID();
  try {
    await prisma.tenant.create({ data: { id, name: "Cadastro mensal", slug: `cadastro-mensal-${id}` } });
    await prisma.party.createMany({
      data: [
        ["A anterior", "2026-05-31T23:59:59.999Z"],
        ["B começo do mês", "2026-06-01T00:00:00.000Z"],
        ["C fim do mês", "2026-06-30T23:59:59.999Z"],
        ["D posterior", "2026-07-01T00:00:00.000Z"],
      ].map(([display_name, date]) => ({
        tenant_id: id, kind: "PERSON", display_name, document_type: "NONE",
        identity_confidence: "PROVISIONAL", created_at: new Date(date),
      })),
    });
    const repository = new RlsPrismaPartyRepository(prisma);
    const input = {
      tenantId: id, filter: "all", pageSize: 1,
      createdIn: { gte: new Date("2026-06-01T00:00:00.000Z"), lt: new Date("2026-07-01T00:00:00.000Z") },
    } as const;
    const first = await repository.registry({ ...input, page: 1 });
    const second = await repository.registry({ ...input, page: 2 });
    assert.equal(first.total, 2);
    assert.equal(second.total, 2);
    assert.deepEqual(first.rows.map(({ party }) => party.displayName), ["B começo do mês"]);
    assert.deepEqual(second.rows.map(({ party }) => party.displayName), ["C fim do mês"]);
    assert.deepEqual(first.registrationsByMonth, [
      { month: "2026-05", total: 1 }, { month: "2026-06", total: 2 }, { month: "2026-07", total: 1 },
    ]);
  } finally {
    try {
      await prisma.party.deleteMany({ where: { tenant_id: id } });
      await prisma.tenant.deleteMany({ where: { id } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
