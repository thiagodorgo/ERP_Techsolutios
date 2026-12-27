import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });

  test("contador de pátio distingue espera por motorista no repositório", async () => {
    assert.ok(connectionString, "DATABASE_URL é obrigatório para o teste de banco");
    const admin = createPrismaClient(connectionString);
    try {
      const role = await createEphemeralRole(admin, connectionString);
      try {
        const repository = new PrismaLegacyImportRepository(role.client as unknown as PrismaClient);
        const suffix = randomUUID().slice(0, 8);
        const tenant = await admin.tenant.create({ data: { name: `M09 ${suffix}`, slug: `m09-contagem-${suffix}` } });
        const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${suffix}`, code: `F-${suffix}` } });
        const batch = await repository.createBatch(tenant.id, {
          sourceSnapshot: `sintetico-${randomUUID()}`, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
        });
        const empty = Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith("atendimento.")).map(({ itemId }) => [itemId.slice("atendimento.".length), null]));
        const row = { ...empty, at_empresa: 8, at_data: "2026-01-15", at_hora: "10:30", at_aberto: "S", at_em_atendimento: "N", at_chegou: "N" };
        const result = await repository.projectM09Foundation!(tenant.id, {
          sourceSystem: "patio_legacy", importBatchId: batch.id, inventory, sourceOrganizationMap: { "8": branch.id },
          atendimentoRows: [{ ...row, at_id: 1 }, { ...row, at_id: 2 }, { ...row, at_id: 3, at_motorista: 999 }],
        });
        assert.equal(result.held, 3);
        assert.equal(result.callsHeldWithoutYard, 2);
        assert.equal(result.removalCalls, 0);
      } finally { await role.cleanup(); }
    } finally { await admin.$disconnect(); }
  });
