import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import express from "express";

import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { PrismaPatiosDashboardRepository } from "../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js";
import { createPatiosDashboardRouter } from "../src/modules/patios-dashboard/patios-dashboard.routes.js";
import {
  getMemoryPatiosDashboardRepositoryForTests,
  PatiosDashboardService,
} from "../src/modules/patios-dashboard/patios-dashboard.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

test("T-F09-SVC · JSON e CSV aplicam o mesmo recorte de pátio na rota do painel", async () => {
  const tenantId = randomUUID();
  const branchId = randomUUID();
  const userA = randomUUID();
  const userOrg = randomUUID();
  const userWithoutScope = randomUUID();
  const yards = getMemoryYardRepositoryForTests();
  const yardA = await yards.createYard({ tenantId, branchId, name: "Pátio A", address: "Rua A", timezone: "America/Sao_Paulo" });
  const yardB = await yards.createYard({ tenantId, branchId, name: "Pátio B", address: "Rua B", timezone: "America/Sao_Paulo" });
  const impound = getMemoryImpoundRepositoryForTests();
  const enteredAt = new Date("2025-11-05T12:00:00Z");
  const seed = (yardId: string, vehiclePlate: string) => {
    const id = randomUUID();
    impound.seedProcessForTests({
      id, tenantId, branchId, yardId, enteredAt, vehiclePlate,
      profileId: randomUUID(),
      originAuthority: "Autoridade F09",
      vehicleUnidentified: false,
      status: "ACTIVE_CUSTODY",
      custodySeqHead: 0,
      createdAt: enteredAt,
      updatedAt: enteredAt,
    });
    return id;
  };
  const processA = seed(yardA.id, "FQA1A01");
  const processB = seed(yardB.id, "FQB1B02");
  const service = new PatiosDashboardService(getMemoryPatiosDashboardRepositoryForTests(), {
    async listByUserForTenant(userId) {
      if (userId === userA) return [{ scope_type: "YARD", yard_id: yardA.id }];
      if (userId === userOrg) return [{ scope_type: "ORGANIZATION" }];
      return [];
    },
  }, yards);

  const app = express();
  app.use("/api/v1", createPatiosDashboardRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    const base = await getBaseUrl(server);
    async function verify(userId: string, expectedIds: string[], expectedPlates: string[], yardId?: string) {
      const headers = {
        "x-tenant-id": tenantId,
        "x-user-id": userId,
        "x-role": "manager",
        "x-permissions": "impound:read,impound:read_dashboard,reports:export",
      };
      const query = new URLSearchParams({ startDate: "2025-11-01", endDate: "2025-11-30" });
      if (yardId) query.set("yardId", yardId);
      const route = `${base}/api/v1/patios/dashboard/summary`;
      const json = await fetch(`${route}?${query}`, { headers });
      assert.equal(json.status, 200);
      const { data } = await json.json() as {
        data: { totalProcesses: number; statistics: { analyticalList: { processId: string }[] } };
      };
      query.set("format", "csv");
      const csv = await fetch(`${route}?${query}`, { headers });
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get("content-type") ?? "", /^text\/csv\b/i);
      const rows = (await csv.text()).trim().split(/\r?\n/).slice(1);
      assert.equal(rows.pop()?.split(";")[0], "TOTAL");
      const plates = rows.map((row) => row.split(";")[0]);
      assert.deepEqual({
        total: data.totalProcesses,
        ids: data.statistics.analyticalList.map((row) => row.processId).sort(),
        plates: plates.sort(),
      }, { total: expectedIds.length, ids: [...expectedIds].sort(), plates: [...expectedPlates].sort() });
    }

    await verify(userA, [processA], ["FQA1A01"]);
    await verify(userWithoutScope, [], []);
    await verify(userOrg, [processA, processB], ["FQA1A01", "FQB1B02"]);
    await verify(userOrg, [processA], ["FQA1A01"], yardA.id);
  } finally {
    await closeServer(server);
  }
});

test("T-F09-QUERY · o agregado e a coorte incluem o predicado Prisma de pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const now = new Date("2025-11-30T12:00:00Z");
  const start = new Date("2025-11-01T03:00:00Z");
  const endExclusive = new Date("2025-12-01T03:00:00Z");
  const queryReached = new Error("consulta capturada na fronteira Prisma");
  function capture(where: Prisma.ImpoundProcessWhereInput | undefined, expected: Prisma.ImpoundProcessWhereInput): never {
    assert.deepEqual(where, expected);
    throw queryReached;
  }

  const cases: [string[], Prisma.ImpoundProcessWhereInput][] = [
    [[yardId], { OR: [{ yard_id: { in: [yardId] } }] }],
    [[], { id: { in: [] } }],
  ];
  for (const [allowedYardIds, actorWhere] of cases) {
    const scope = { AND: [{ tenant_id: tenantId }, actorWhere, {}] };
    const client = {
      async $queryRaw() { return []; },
      impoundProcess: {
        async groupBy({ where }: Prisma.ImpoundProcessGroupByArgs) {
          capture(where, scope);
        },
        async findMany({ where }: Prisma.ImpoundProcessFindManyArgs) {
          capture(where, { ...scope, entered_at: { gte: start, lt: endExclusive } });
        },
      },
      processNotification: { async count() { return 0; } },
      impoundRelease: { async count() { return 0; } },
      settlementAllocation: {
        async groupBy() { return []; },
        async aggregate() { return { _sum: { amount: null } }; },
      },
    };
    const repository = new PrismaPatiosDashboardRepository(client as unknown as Prisma.TransactionClient);
    await assert.rejects(repository.getSummary({ tenantId, now, allowedYardIds }), (error) => error === queryReached);
    await assert.rejects(repository.getStatistics({
      tenantId, allowedYardIds, startDate: "2025-11-01", endDate: "2025-11-30", start, endExclusive, cutoff: now,
    }), (error) => error === queryReached);
  }
});
