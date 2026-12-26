import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { PrismaExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup-prisma.repository.js";

test("busca encontrada sem contato não cria pessoa nem vínculo e preserva a consulta", async () => {
  let parties = 0;
  let roles = 0;
  let saved: any;
  const tx = {
    $queryRaw: async () => [{ id: "process" }],
    $executeRaw: async () => 1,
    processPartyRole: { findFirst: async () => null, create: async () => { roles++; } },
    party: { findFirst: async () => null, create: async () => { parties++; return { id: "party" }; } },
    partyContact: { findMany: async () => [], createMany: async () => {} },
    externalLookupCall: { create: async ({ data }: any) => { saved = data; return { id: "call", source: data.source, occurred_at: new Date() }; } },
  };
  const client = { $transaction: async (fn: any) => fn(tx) } as unknown as PrismaClient;
  const repository = new PrismaExternalLookupRepository(client);
  const outcome = await repository.recordResult({ tenantId: "tenant", userId: "user", processId: "process", source: "test", unitCost: "0", currency: "BRL", reservation: { id: "reservation", remaining: 0, usageDate: "2026-12-26" }, result: { status: "FOUND", owner: { displayName: "Pessoa sintética", documentType: "CPF", documentKey: "11144477735" }, opaqueResult: { reference: "synthetic" } } });
  assert.equal(outcome.status, "FOUND");
  assert.equal(outcome.partyCreated, false);
  assert.equal(outcome.partyId, undefined);
  assert.equal(outcome.application, "NOT_APPLIED");
  assert.equal(parties, 0);
  assert.equal(roles, 0);
  assert.deepEqual(saved.result_opaque, { reference: "synthetic" });
});

