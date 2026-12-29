import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { PrismaAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { hashPassword } from "../src/modules/authority/authority-password.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityReportService } from "../src/modules/authority/authority-report.service.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { MonthlyAuthorityService, PrismaMonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import { createMemoryNotificationEdictService } from "../src/modules/reports/notification-edict.service.js";
import { createPortalApp } from "../src/portal-app.js";

test("T-MO-08/09-db portal entrega só a unidade do órgão no mesmo pátio e entre organizações", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url);
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());

  async function seedOrganization(prefix: string) {
    const tenantId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, slug: "monthly-portal-" + tenantId, name: "Órgão sintético" } });
    return withTenantRls(db, tenantId, async (tx) => {
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, code: "F1", name: "Filial" } });
      const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "Rua A" } });
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
      const type = await tx.vehicleType.create({ data: { tenant_id: tenantId, name: "Passeio", category: "CAR" } });
      const root = await tx.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: "Órgão A" } });
      const child = await tx.authorityUnit.create({
        data: { tenant_id: tenantId, kind: "DELEGACIA", parent_unit_id: root.id, name: "Unidade A" },
      });
      const sibling = await tx.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: "Órgão B" } });
      for (const [unit, suffix] of [[child, "1"], [sibling, "2"]] as const) {
        const work = await tx.workOrder.create({
          data: { tenant_id: tenantId, code: prefix + suffix, title: "OS sintética", authority_unit_id: unit.id, yard_id: yard.id },
        });
        await tx.impoundProcess.create({ data: {
          tenant_id: tenantId, branch_id: branch.id, yard_id: yard.id, profile_id: profile.id,
          service_order_id: work.id, vehicle_type_id: type.id, status: "ACTIVE_CUSTODY",
          origin_authority: "Órgão sintético", entered_at: new Date("2026-11-03T12:00:00Z"),
          vehicle_plate: prefix + "1A0" + suffix, owner_name: "Proprietário sintético", driver_name: "Condutor sintético",
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_eligible_business_days, regime_daily_model: profile.daily_model,
          regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
        } });
      }
      return { tenantId, root, sibling, yard, type };
    });
  }

  const a = await seedOrganization("AAA");
  const b = await seedOrganization("BBB");
  await seedOrganization("CCC");

  const credentials = new PrismaAuthorityCredentialRepository(db);
  const units = new PrismaAuthorityUnitRepository(db);
  const credential = await credentials.create({
    tenantId: a.tenantId, authorityName: a.root.name, authorityUnitId: a.root.id, username: "leitor-" + randomUUID().slice(0, 8),
    passwordHash: await hashPassword("fixture-password", { N: 2 ** 10, r: 8, p: 1, keylen: 32 }), createdBy: null,
  });
  const secret = "monthly-portal-db-test-only-session-secret";
  const token = await signAuthoritySession({ credentialId: credential.id }, { secret });
  const monthly = new MonthlyAuthorityService(new PrismaMonthlyAuthoritySource(db), async () => null);
  const reports = new AuthorityReportService({
    tenantId: a.tenantId, units, credentials, accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS), logSecret: "monthly-portal-db-test-only-log-secret",
    sessionSecret: secret, minLatencyMs: 0, edicts: createMemoryNotificationEdictService(), monthlyInformation: async () => monthly,
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, undefined, async () => reports);
  const server = createPortalApp({ authorityRouter: router }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const report = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/portal/v1/authority/reports/monthly-information";
  const headers = { authorization: "Bearer " + token };
  const filters = "?month=2026-11&yardId=" + a.yard.id + "&vehicleTypeId=" + a.type.id;
  const listed = await fetch(report + filters, { headers });
  assert.equal(listed.status, 200);
  const { data } = await listed.json();
  assert.equal(data.total, 1);
  assert.deepEqual(data.totals, { collected: 1, released: 0, inYard: 1, receivedAmount: "0,00" });
  assert.deepEqual(data.items.map(({ plate, ownerName, driverName }: { plate: string; ownerName: string | null; driverName: string | null }) =>
    [plate, ownerName, driverName]), [["AAA1A01", null, null]]);
  for (const unit of [a.sibling.id, b.root.id, randomUUID()]) {
    const filtered = await fetch(report + filters + "&authorityUnitId=" + unit, { headers });
    assert.equal(filtered.status, 200);
    assert.deepEqual((await filtered.json()).data.items, []);
  }
  const exported = await fetch(report + "/export" + filters, { headers });
  assert.equal(exported.status, 200);
  const rows = readXlsx(Buffer.from(await exported.arrayBuffer())).rows;
  assert.equal(rows[4]?.cells[0]?.text, "AAA1A01");
  assert.equal(rows[5]?.cells.find(({ column }) => column === "E")?.text, "1");
  assert.equal(rows[4]?.cells.find(({ column }) => column === "K")?.text ?? "", "");
  await credentials.updateStatus(a.tenantId, credential.id, "SUSPENDED");
  assert.equal((await fetch(report + filters, { headers })).status, 401);
});
