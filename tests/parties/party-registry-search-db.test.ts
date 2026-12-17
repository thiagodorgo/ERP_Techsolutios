import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../../src/database/pg-connection.js";
import { PrismaPartyRepository } from "../../src/modules/parties/party-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "../helpers/auth-identity-fixture.js";

test("party-registry-search-db: sends the complete tenant predicate and stable pagination to Prisma", async () => {
  const calls: Array<{ kind: string; args: unknown }> = [];
  const client = {
    party: {
      count: async (args: unknown) => { calls.push({ kind: "count", args }); return 0; },
      findMany: async (args: unknown) => { calls.push({ kind: "findMany", args }); return []; },
    },
  } as unknown as PrismaClient;
  const repository = new PrismaPartyRepository(client);
  await repository.searchRegistry({ tenantId: "tenant-a", search: "Busca", page: 2, pageSize: 25 });
  assert.deepEqual(calls, [
    {
      kind: "count",
      args: {
        where: {
          tenant_id: "tenant-a",
          canonical_party_id: null,
          OR: [
            { display_name: { contains: "Busca", mode: "insensitive" } },
            { trade_name: { contains: "Busca", mode: "insensitive" } },
            { document_key: { contains: "Busca" } },
          ],
        },
      },
    },
    {
      kind: "findMany",
      args: {
        where: {
          tenant_id: "tenant-a",
          canonical_party_id: null,
          OR: [
            { display_name: { contains: "Busca", mode: "insensitive" } },
            { trade_name: { contains: "Busca", mode: "insensitive" } },
            { document_key: { contains: "Busca" } },
          ],
        },
        include: { documents: true, contacts: true, kinds: true },
        orderBy: [{ display_name: "asc" }, { id: "asc" }],
        skip: 25,
        take: 25,
      },
    },
  ]);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("party-registry-search-db: isolates explicit predicate and RLS with NOBYPASSRLS", {
    skip: "Set DATABASE_URL and migrate PostgreSQL to execute this test.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const { prisma } = await import("../../src/database/prisma.js");
  const { RlsPrismaPartyRepository } = await import("../../src/modules/parties/party-prisma.repository.js");
  let role: EphemeralRole | undefined;
  const fixture = { tenantA: "", tenantB: "" };

  before(async () => {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `Search A ${suffix}`, slug: `search-a-${suffix}` } });
    const tenantB = await prisma.tenant.create({ data: { name: `Search B ${suffix}`, slug: `search-b-${suffix}` } });
    fixture.tenantA = tenantA.id;
    fixture.tenantB = tenantB.id;
    for (const [tenantId, label, document] of [
      [tenantA.id, "Busca Compartilhada A", "52998224725"],
      [tenantB.id, "Busca Compartilhada B", "11144477735"],
    ] as const) {
      await prisma.party.create({
        data: {
          tenant_id: tenantId,
          kind: "PERSON",
          display_name: label,
          document_type: "CPF",
          document_key: document,
          identity_confidence: "CONFIRMED",
          is_active: true,
        },
      });
    }
    role = await createEphemeralRole(prisma, connectionString, createPrismaClient);
  });

  after(async () => {
    try {
      await role?.drop();
      await prisma.party.deleteMany({ where: { tenant_id: { in: [fixture.tenantA, fixture.tenantB] } } });
      await prisma.tenant.deleteMany({ where: { id: { in: [fixture.tenantA, fixture.tenantB] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  test("party-registry-search-db: isolates explicit predicate and RLS with NOBYPASSRLS", async () => {
    assert.ok(role);
    const [who] = await role.client.$queryRaw<Array<{ su: boolean; by: boolean }>>`
      SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(who, { su: false, by: false });
    const repository = new RlsPrismaPartyRepository(role.client);
    const resultA = await repository.searchRegistry({ tenantId: fixture.tenantA, search: "Busca Compartilhada", page: 1, pageSize: 25 });
    const resultB = await repository.searchRegistry({ tenantId: fixture.tenantB, search: "Busca Compartilhada", page: 1, pageSize: 25 });
    assert.equal(resultA.total, 1);
    assert.equal(resultA.rows.length, 1);
    assert.equal(resultA.rows[0]?.party.tenantId, fixture.tenantA);
    assert.equal(resultB.total, 1);
    assert.equal(resultB.rows.length, 1);
    assert.equal(resultB.rows[0]?.party.tenantId, fixture.tenantB);
  });
}
