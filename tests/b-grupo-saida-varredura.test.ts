import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { PrismaEconomicGroupsRepository } from "../src/modules/subscription-billing/economic-groups/economic-groups.prisma.js";
import { lockGroupExitMemberships } from "../src/modules/subscription-billing/economic-groups/group-exit.projection.js";

const groupId = "10000000-0000-4000-8000-000000000001";
const today = "2026-12-30";

test("P-GRUPO-SAIDA-PERCORRE-TODAS: 100 organizações são consultadas uma vez para descobrir membros", async () => {
  const tenants = Array.from({ length: 100 }, (_, index) => ({ id: `org-${index}` }));
  const members = [tenants[1]!, tenants[99]!];
  const readIds: string[] = [];
  let lists = 0;
  const tx = {
    tenant: { findMany: async () => { lists++; return tenants; } },
    economicGroupMember: {
      async findFirst({ where }: { where: { tenant_id: string } }) {
        readIds.push(where.tenant_id);
        return members.some(({ id }) => id === where.tenant_id) ? { tenant_id: where.tenant_id } : null;
      },
      async findMany({ where }: { where: { tenant_id: string } }) {
        return [{ id: `vinculo-${where.tenant_id}`, tenant_id: where.tenant_id, group_id: groupId, valid_from: new Date(today), valid_to: null }];
      },
    },
    $executeRaw: async () => 1,
    $queryRaw: async () => members,
  } as unknown as Prisma.TransactionClient;

  const result = await lockGroupExitMemberships(tx, groupId, today, []);
  assert.equal(lists, 1);
  assert.deepEqual(readIds, tenants.map(({ id }) => id));
  assert.deepEqual(result.before.map(({ tenantId }) => tenantId), members.map(({ id }) => id));
});

test("P-GRUPO-SAIDA-PERCORRE-TODAS: abertura avulsa trava o grupo antes de gravar", async () => {
  const events: string[] = [];
  const tenantId = "20000000-0000-4000-8000-000000000001";
  const date = new Date(today);
  const tx = {
    async $queryRaw(query: TemplateStringsArray, id: string) {
      assert.match(query.join("?"), /FROM economic_groups.*FOR UPDATE/s);
      assert.equal(id, groupId);
      events.push("lock");
      return [{ id: groupId }];
    },
    $executeRaw: async () => 1,
    economicGroupMember: {
      async create() {
        events.push("open");
        return { id: "vinculo", tenant_id: tenantId, group_id: groupId, valid_from: date, valid_to: null, created_at: date, updated_at: date };
      },
    },
  };
  const client = { $transaction: async (fn: (arg: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as PrismaClient;
  const result = await new PrismaEconomicGroupsRepository(client).applyMembershipChanges({
    closes: [], opens: [{ tenantId, groupId, validFrom: today, createdBy: null }],
  });
  assert.equal(result.opened[0]?.tenantId, tenantId);
  assert.deepEqual(events, ["lock", "open"]);
});
