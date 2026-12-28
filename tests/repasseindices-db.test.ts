import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";

const indexes = [
  {
    mutation: "M24b",
    name: "payout_rules_active_yard_item_key",
    definition:
      "CREATE UNIQUE INDEX payout_rules_active_yard_item_key ON public.payout_rules USING btree (tenant_id, yard_id, price_sheet_item_id) WHERE ((status = 'ACTIVE'::text) AND (scope = 'YARD_ITEM'::text))",
    predicate: "((status = 'DRAFT'::text) AND (scope = 'YARD_ITEM'::text))",
  },
  {
    mutation: "M24c",
    name: "payout_rules_version_yard_key",
    definition:
      "CREATE UNIQUE INDEX payout_rules_version_yard_key ON public.payout_rules USING btree (tenant_id, yard_id, version) WHERE ((scope = 'YARD'::text) AND (version > 0))",
    predicate: "((scope = 'YARD'::text) AND (version >= 0))",
  },
  {
    mutation: "M24d",
    name: "payout_rules_version_yard_item_key",
    definition:
      "CREATE UNIQUE INDEX payout_rules_version_yard_item_key ON public.payout_rules USING btree (tenant_id, yard_id, price_sheet_item_id, version) WHERE ((scope = 'YARD_ITEM'::text) AND (version > 0))",
    predicate: "((scope = 'YARD_ITEM'::text) AND (version >= 0))",
  },
] as const;

type Index = (typeof indexes)[number];

function normalizeDefinition(value: string): string {
  return value.replaceAll('"', "").replace(/\s+/g, " ").trim();
}

async function assertIndexDefinition(database: Prisma.TransactionClient, index: Index) {
  const rows = await database.$queryRaw<Array<{ indexdef: string }>>`
    SELECT indexdef
    FROM pg_catalog.pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'payout_rules'
      AND indexname = ${index.name}
  `;

  assert.equal(rows.length, 1, `public.payout_rules: ${index.name} deve aparecer uma vez`);
  assert.equal(
    normalizeDefinition(rows[0].indexdef),
    normalizeDefinition(index.definition),
    `public.payout_rules: definição integral de ${index.name}`,
  );
}

const connectionString = process.env.DATABASE_URL;
const mutationId = process.env.REPASSE_INDICES_MUTATION;

test(
  "T-F3-DB-03b: três índices de regra sem prova do dono têm nome e indexdef esperados",
  { skip: !connectionString && !mutationId && "Roda no job backend-postgres." },
  async () => {
    assert.ok(connectionString, "DATABASE_URL é obrigatória");
    const mutation = indexes.find((index) => index.mutation === mutationId);
    if (mutationId) {
      assert.ok(mutation, `Controle desconhecido: ${mutationId}`);
      const url = new URL(connectionString);
      assert.equal(url.hostname, "127.0.0.1");
      assert.ok(url.port && url.port !== "5432" && url.port !== "6379");
      assert.equal(url.pathname, "/d1nrepasseindices-2712");
      assert.equal(url.search, "", "Use a URL direta do banco descartável");
    }

    const database = createPrismaClient(connectionString);
    try {
      for (const index of indexes) {
        await assertIndexDefinition(database, index);
      }

      if (mutation) {
        // O controle propaga a falha da mesma asserção usada na base verde.
        // Ambos os comandos DDL são revertidos, inclusive se o controle sobreviver.
        const [createIndex] = mutation.definition.split(" WHERE ");
        try {
          await database.$transaction(async (transaction) => {
            await transaction.$executeRawUnsafe(`DROP INDEX public.${mutation.name}`);
            await transaction.$executeRawUnsafe(`${createIndex} WHERE ${mutation.predicate}`);
            await assertIndexDefinition(transaction, mutation);
            throw new Error(`${mutation.mutation} sobreviveu à comparação da definição integral`);
          });
        } finally {
          await assertIndexDefinition(database, mutation);
        }
      }
    } finally {
      await database.$disconnect();
    }
  },
);
