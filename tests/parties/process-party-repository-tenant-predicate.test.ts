import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { PrismaProcessPartyRoleRepository } from "../../src/modules/parties/process-party-prisma.repository.js";

type CapturedCall = { kind: string; args: unknown };

// B-LEG-M08-03b (T-11P, E-04) — predicado explícito de `listByParty`: o repositório real monta UM
// `where` com `tenant_id` E `party_id` e passa ao Prisma. A prova é uma espinha sobre o executor
// (Prisma) e assere o argumento COMPLETO por igualdade estrutural — não por busca de texto.

function createPrismaSpy(calls: CapturedCall[]): PrismaClient {
  return {
    processPartyRole: {
      findMany: async (args: unknown) => {
        calls.push({ kind: "findMany", args });
        return [];
      },
    },
  } as unknown as PrismaClient;
}

function assertCompleteTenantPartyPredicate(
  calls: CapturedCall[],
  tenantId: string,
  partyId: string,
): void {
  assert.deepEqual(calls, [
    {
      kind: "findMany",
      args: {
        where: { tenant_id: tenantId, party_id: partyId },
        orderBy: { created_at: "asc" },
      },
    },
  ]);
}

test("process-party-repository-tenant-predicate: listByParty sends the complete tenant+party predicate to Prisma", async () => {
  const calls: CapturedCall[] = [];
  const client = createPrismaSpy(calls);

  const repository = new PrismaProcessPartyRoleRepository(client);
  await repository.listByParty("tenant-a", "party-a");

  assertCompleteTenantPartyPredicate(calls, "tenant-a", "party-a");
});

test("process-party-repository-tenant-predicate: the same oracle rejects a synthetic where without tenant", async () => {
  const calls: CapturedCall[] = [];
  const client = createPrismaSpy(calls);

  await client.processPartyRole.findMany({
    where: { party_id: "party-a" },
    orderBy: { created_at: "asc" },
  });

  assert.deepEqual(calls, [
    {
      kind: "findMany",
      args: {
        where: { party_id: "party-a" },
        orderBy: { created_at: "asc" },
      },
    },
  ]);

  assert.throws(
    () => assertCompleteTenantPartyPredicate(calls, "tenant-a", "party-a"),
    assert.AssertionError,
  );
});
