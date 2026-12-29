import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { MonthlyAuthorityService, PrismaMonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";

test("T-MO-12-db console mantém snapshot entre páginas síncronas e do job", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url);
  const writer = createPrismaClient(url);
  const reader = new PrismaClient({ adapter: createPgAdapter(url), log: [{ level: "query", emit: "event" }] });
  t.after(() => Promise.all([reader.$disconnect(), writer.$disconnect()]).then(() => undefined));

  const tenantId = randomUUID();
  const targetId = randomUUID();
  const userId = randomUUID();
  await writer.tenant.create({ data: { id: tenantId, slug: "monthly-snapshot-" + tenantId, name: "Organização sintética" } });
  const fixture = await withTenantRls(writer, tenantId, async (tx) => {
    const user = await tx.user.create({ data: { id: userId, tenant_id: tenantId, name: "Leitor", email: userId + "@example.test", status: "active" } });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
    } });
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, code: "F1", name: "Filial" } });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "A", address: "Rua A" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    return {
      tenant_id: tenantId, yard_id: yard.id, branch_id: branch.id, profile_id: profile.id,
      origin_authority: "Amostra", entered_at: new Date("2026-11-03T12:00:00Z"), status: "ACTIVE_CUSTODY",
      vehicle_unidentified: true, unidentified_reason: "Veículo sintético",
      regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
      regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
      regime_auction_edict_business_days: profile.auction_eligible_business_days, regime_daily_model: profile.daily_model,
      regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
    };
  });
  for (let page = 0; page < 4; page++) {
    await withTenantRls(writer, tenantId, (tx) => tx.impoundProcess.createMany({
      data: Array.from({ length: 500 }, () => ({ ...fixture })),
    }));
  }
  await withTenantRls(writer, tenantId, (tx) => tx.impoundProcess.create({ data: {
    ...fixture, id: targetId, entered_at: new Date("2026-11-04T12:00:00Z"), vehicle_model: "MODELO-ATUAL",
  } }));

  let afterFirstPage: (() => Promise<void>) | undefined;
  let queryCount = 0;
  reader.$on("query", ({ query }) => {
    if (/^\s*(SELECT|INSERT|WITH)\b/i.test(query) && !query.includes("set_config(")) queryCount++;
  });
  const observed = reader.$extends({
    query: {
      impoundProcess: {
        async findMany({ args, query }) {
          const rows = await query(args);
          if (args.select?.removal_document_number && afterFirstPage) {
            const write = afterFirstPage;
            afterFirstPage = undefined;
            await write();
          }
          return rows;
        },
      },
    },
  }) as unknown as PrismaClient;
  function changeModel(model: string) {
    return withTenantRls(writer, tenantId, (tx) => tx.impoundProcess.updateMany({
      where: { tenant_id: tenantId, id: targetId }, data: { vehicle_model: model },
    })).then(() => undefined);
  }
  const actor: ReportActor = {
    tenantId, userId, roles: ["manager"], permissions: ["reports:read", "reports:money:read", "reports:export"], explicitPermissions: true,
  };
  const source = new PrismaMonthlyAuthoritySource(observed);
  const filters = { month: "2026-11", dateMode: "entry" } as const;
  const synchronous = new MonthlyAuthorityService(source, async () => actor);
  afterFirstPage = () => changeModel("MODELO-SEGUNDO");
  const file = (await synchronous.exportConsole(actor, randomUUID(), filters)).file;
  assert.ok(file);
  assert.equal(afterFirstPage, undefined);
  const initialCount = queryCount;
  assert.ok(initialCount <= 20 + 12 * 2, "consultas no síncrono: " + initialCount);

  // A grade de 42 colunas neste teste excede o limite padrão do leitor do leilão.
  const readLimits = { maxFileBytes: 8 * 1024 * 1024 };
  const workbook = readXlsx(file.body, readLimits).rows;
  assert.equal(workbook[4 + 2000]?.cells.find(({ column }) => column === "C")?.text, "MODELO-ATUAL");
  assert.equal(workbook[4 + 2001]?.cells.find(({ column }) => column === "E")?.text, "2001");
  assert.equal(workbook[4 + 2004]?.cells.find(({ column }) => column === "E")?.text, "0,00");

  await withTenantRls(writer, tenantId, (tx) => tx.impoundProcess.create({ data: fixture }));
  afterFirstPage = () => changeModel("MODELO-TERCEIRO");
  queryCount = 0;
  const grown = (await synchronous.exportConsole(actor, randomUUID(), filters)).file;
  assert.ok(grown);
  assert.equal(afterFirstPage, undefined);
  assert.equal(queryCount, initialCount, "mesmos braços e número de páginas mantêm o orçamento");
  assert.equal(readXlsx(grown.body, readLimits).rows[4 + 2001]?.cells.find(({ column }) => column === "C")?.text, "MODELO-SEGUNDO");

  let run: (() => Promise<void>) | undefined;
  const queued = new MonthlyAuthorityService(source, async () => actor, undefined, { schedule(task) { run = task; } }, 2000);
  const job = await queued.exportConsole(actor, randomUUID(), filters);
  assert.equal(job.status, 202);
  assert.ok(job.jobId && run);
  afterFirstPage = () => changeModel("MODELO-QUARTO");
  await run();
  assert.equal(afterFirstPage, undefined);
  const ready = (await queued.getExport({ kind: "console", actor }, job.jobId)).file;
  assert.ok(ready);
  const jobRows = readXlsx(ready.body, readLimits).rows;
  assert.equal(jobRows[4 + 2001]?.cells.find(({ column }) => column === "C")?.text, "MODELO-TERCEIRO");
  assert.equal(jobRows[4 + 2002]?.cells.find(({ column }) => column === "E")?.text, "2002");
});
