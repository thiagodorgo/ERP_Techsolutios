import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import type { LegacyM09Row } from "../src/modules/legacy-import/importers/m09.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (correção) — o ESCRITOR Prisma real de `ensureTowDriver`: repetir a carga não
// apaga o nome nem o pátio já preenchidos pela equipe, e o nome que falta é recuperado da pessoa já
// projetada pelo M08 (motoristas.mt_descricao → Party), sem mexer no inventário do M09. O alvo em
// memória (MemoryTarget) devolve o id existente sem tocar nos campos e esconde o defeito; aqui a
// prova é contra o `tx.towDriver.update` de verdade.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1)
  .map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });

const motorista = (): LegacyM09Row => ({ mt_id: 1, mt_empresa: "", mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "" });

if (!connectionString) {
  test("T-14/T-15 carga de guincheiro no banco real exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("T-14-replay: repetir a carga não apaga full_name nem pátio corrigidos pela equipe (escritor Prisma real)", async () => {
    const admin = createPrismaClient(connectionString);
    try {
      const role = await createEphemeralRole(admin, connectionString);
      try {
        const repository = new PrismaLegacyImportRepository(role.client as unknown as PrismaClient);
        const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
        const tenant = await admin.tenant.create({ data: { name: `Carga replay ${suffix}`, slug: `cad-replay-${suffix}` } });
        const tenantId = tenant.id;
        const supplier = await admin.supplier.create({ data: { tenant_id: tenantId, name: `Prestador ${suffix}` } });
        const yard = await admin.yard.create({ data: { tenant_id: tenantId, name: `Pátio ${suffix}`, address: "Endereço sintético" } });
        const yard2 = await admin.yard.create({ data: { tenant_id: tenantId, name: `Pátio 2 ${suffix}`, address: "Endereço sintético" } });

        const novoLote = () => repository.createBatch(tenantId, {
          sourceSnapshot: `s-${randomUUID()}`, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
        });
        const primeiro = await novoLote();
        await repository.putRecordMap(tenantId, {
          sourceSystem: "patio_legacy", sourceTable: "auto_socorro", sourceKey: "26", targetModel: "Supplier",
          targetId: supplier.id, relationType: "1:1", importBatchId: primeiro.id,
        });

        const carregar = async () => {
          const lote = await novoLote();
          return repository.projectM09Foundation!(tenantId, {
            sourceSystem: "patio_legacy", importBatchId: lote.id, inventory,
            reboqueRows: [], veiculoAutorizadoRows: [], motoristaRows: [motorista()],
            autoridadeRows: [], atendimentoRows: [], veiculoRows: [], atendimentoSeguradoraRows: [],
            departamentoRows: [], userRows: [], sourceOrganizationMap: {}, towDriverYardMap: { "1": yard.id },
          });
        };

        await carregar();
        const criado = await admin.towDriver.findFirst({ where: { tenant_id: tenantId } });
        assert.ok(criado, "primeira carga cria o guincheiro");
        assert.equal(criado!.full_name, null, "sem nome no legado o guincheiro nasce incompleto (Falta completar)");

        // A equipe completa o nome à mão e move o guincheiro para outro pátio.
        await admin.towDriver.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: criado!.id } },
          data: { full_name: "Nome corrigido", yard_id: yard2.id },
        });

        await carregar(); // replay da mesma linha

        const depois = await admin.towDriver.findFirst({ where: { tenant_id: tenantId, id: criado!.id } });
        assert.equal(depois?.full_name, "Nome corrigido", "replay não apaga o nome completado à mão");
        assert.equal(depois?.yard_id, yard2.id, "replay não move o pátio corrigido pela equipe");
      } finally {
        await role.drop();
      }
    } finally {
      await admin.$disconnect();
    }
  });

  test("T-15-nome: nome ausente no M09 é recuperado da pessoa já projetada pelo M08 (Party)", async () => {
    const admin = createPrismaClient(connectionString);
    try {
      const role = await createEphemeralRole(admin, connectionString);
      try {
        const repository = new PrismaLegacyImportRepository(role.client as unknown as PrismaClient);
        const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
        const tenant = await admin.tenant.create({ data: { name: `Carga nome ${suffix}`, slug: `cad-nome-${suffix}` } });
        const tenantId = tenant.id;
        const supplier = await admin.supplier.create({ data: { tenant_id: tenantId, name: `Prestador ${suffix}` } });
        const yard = await admin.yard.create({ data: { tenant_id: tenantId, name: `Pátio ${suffix}`, address: "Endereço sintético" } });

        const novoLote = () => repository.createBatch(tenantId, {
          sourceSnapshot: `s-${randomUUID()}`, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
        });
        const primeiro = await novoLote();
        await repository.putRecordMap(tenantId, {
          sourceSystem: "patio_legacy", sourceTable: "auto_socorro", sourceKey: "26", targetModel: "Supplier",
          targetId: supplier.id, relationType: "1:1", importBatchId: primeiro.id,
        });
        // O M08 já projetou o motorista: Party provisória (motoristas.mt_descricao → Party) + correspondência de origem.
        const party = await admin.party.create({
          data: { tenant_id: tenantId, kind: "PERSON", display_name: "Motorista Legado", document_type: "NONE", document_key: null, identity_confidence: "PROVISIONAL" },
        });
        await repository.putRecordMap(tenantId, {
          sourceSystem: "patio_legacy", sourceTable: "motoristas", sourceKey: "1", targetModel: "Party",
          targetId: party.id, relationType: "1:N", importBatchId: primeiro.id,
        });

        const lote = await novoLote();
        await repository.projectM09Foundation!(tenantId, {
          sourceSystem: "patio_legacy", importBatchId: lote.id, inventory,
          reboqueRows: [], veiculoAutorizadoRows: [], motoristaRows: [motorista()],
          autoridadeRows: [], atendimentoRows: [], veiculoRows: [], atendimentoSeguradoraRows: [],
          departamentoRows: [], userRows: [], sourceOrganizationMap: {}, towDriverYardMap: { "1": yard.id },
        });

        const criado = await admin.towDriver.findFirst({ where: { tenant_id: tenantId } });
        assert.ok(criado, "carga cria o guincheiro");
        assert.equal(criado!.full_name, "Motorista Legado", "o nome é trazido da linha do motorista já projetada pelo M08");
      } finally {
        await role.drop();
      }
    } finally {
      await admin.$disconnect();
    }
  });
}