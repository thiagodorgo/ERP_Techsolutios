import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { PrismaProcessPartyRoleRepository } from "../../src/modules/parties/process-party-prisma.repository.js";

// B-LEG-M08-03b (T-11P, E-04) — predicado explícito de `listByParty`: o repositório real monta UM
// `where` com `tenant_id` E `party_id` e passa ao Prisma. A prova é uma espinha sobre o executor
// (Prisma) e assere o argumento COMPLETO por igualdade estrutural — não por busca de texto.

test("process-party-repository-tenant-predicate: listByParty sends the complete tenant+party predicate to Prisma", async () => {
  const calls: Array<{ kind: string; args: unknown }> = [];
  const client = {
    processPartyRole: {
      findMany: async (args: unknown) => {
        calls.push({ kind: "findMany", args });
        return [];
      },
    },
  } as unknown as PrismaClient;

  const repository = new PrismaProcessPartyRoleRepository(client);
  await repository.listByParty("tenant-a", "party-a");

  assert.deepEqual(calls, [
    {
      kind: "findMany",
      args: {
        where: { tenant_id: "tenant-a", party_id: "party-a" },
        orderBy: { created_at: "asc" },
      },
    },
  ]);
});
