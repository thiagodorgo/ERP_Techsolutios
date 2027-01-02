import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  test("T-26 · ficha fiscal em PostgreSQL", { skip: "Roda na janela backend-postgres." });
} else {
  test("T-26 · rota real usa papel fiscal, organização e pátio persistidos", async (t) => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL ??= "silent";
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const prisma = createPrismaClient(databaseUrl);
    const organizations: string[] = [];
    const registry = globalThis as typeof globalThis & { prisma?: PrismaClient };
    const previousClient = registry.prisma;
    let appRole: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    t.after(async () => {
      try {
        for (const tenantId of organizations) {
          await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
            await tx.impoundRelease.deleteMany({ where: { tenant_id: tenantId } });
            await tx.processCharge.deleteMany({ where: { tenant_id: tenantId } });
            await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
            await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
            await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
            await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
            await tx.rolePermission.deleteMany({ where: { role: { tenant_id: tenantId } } });
            await tx.role.deleteMany({ where: { tenant_id: tenantId } });
            await tx.user.deleteMany({ where: { tenant_id: tenantId } });
            await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
            await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
            await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
            await tx.tenant.delete({ where: { id: tenantId } });
          });
        }
      } finally {
        registry.prisma = previousClient;
        try {
          await appRole?.drop();
        } finally {
          await prisma.$disconnect();
        }
      }
    });
    // O cliente de preparação semeia os registros. A aplicação inteira usa o papel de runtime do arnês.
    appRole = await createEphemeralRole(prisma, databaseUrl);
    registry.prisma = appRole.client;
    const { prisma: appPrisma } = await import("../src/database/prisma.js");
    assert.equal(appPrisma, appRole.client);
    assert.deepEqual(await appPrisma.$queryRaw`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `, [{ rolsuper: false, rolbypassrls: false }]);
    const { createApp } = await import("../src/app.js");
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");

    async function organization({ immutableTrail = false } = {}) {
      const tenant = await prisma.tenant.create({
        data: { name: "Organização fiscal sintética", slug: randomUUID(), modules: ["patios"] },
      });
      // A trilha imutável fica na organização sintética até o descarte do banco do job.
      if (!immutableTrail) organizations.push(tenant.id);
      return tenant.id;
    }
    const tenantId = await organization({ immutableTrail: true });
    const otherTenantId = await organization();
    const firstYard = await prisma.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(prisma, tenantId), name: "Pátio Um", address: "Rua Um", city_ibge_code: "3550308" } });
    const secondYard = await prisma.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(prisma, tenantId), name: "Pátio Dois", address: "Rua Dois", city_ibge_code: "3550308" } });
    const foreignYard = await prisma.yard.create({ data: { tenant_id: otherTenantId, branch_id: await insertFilialSql(prisma, otherTenantId), name: "Pátio Três", address: "Rua Três", city_ibge_code: "3550308" } });
    const profile = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const at = new Date();
    const [custodyProcess] = await prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (
        tenant_id, profile_id, yard_id, origin_authority, status,
        vehicle_unidentified, unidentified_reason, entered_at, removal_document_number
      ) VALUES (
        ${tenantId}::uuid, ${profile.id}::uuid, ${firstYard.id}::uuid, 'Autoridade', 'RELEASED',
        true, 'Vistoria', ${at}, ${randomUUID()}
      ) RETURNING id
    `;
    assert.ok(custodyProcess);
    async function completedRelease(tenantId: string, processId: string, at: Date, settledTotal: string) {
      const release = await prisma.impoundRelease.create({
        data: { tenant_id: tenantId, process_id: processId, kind: "STANDARD", status: "COMPLETED", released_at: at, settled_total: settledTotal },
      });
      await prisma.custodyEvent.create({
        data: {
          tenant_id: tenantId, process_id: processId, seq: 1, type: "RELEASE",
          payload: { releaseId: release.id }, occurred_at: at,
          prev_hash: "0".repeat(64), hash: "1".repeat(64),
        },
      });
    }
    await completedRelease(tenantId, custodyProcess.id, at, "848.02");
    await prisma.processCharge.createMany({
      data: [
        { tenant_id: tenantId, process_id: custodyProcess.id, kind: "ADDITIONAL", description: "Estadia",
          unit_amount: "848.02", total_amount: "848.02", settled_at: at },
        { tenant_id: tenantId, process_id: custodyProcess.id, kind: "ADDITIONAL", description: "Serviço em aberto",
          unit_amount: "86.42", total_amount: "86.42" },
      ],
    });
    async function role(org: string, key: "auditor" | "support", ...permissionKeys: string[]) {
      const record = await prisma.role.create({ data: { tenant_id: org, key, name: key, scope: "tenant" } });
      for (const permissionKey of permissionKeys) {
        const permission = await prisma.permission.upsert({
          where: { key: permissionKey }, create: { key: permissionKey, description: permissionKey }, update: {},
        });
        await prisma.rolePermission.create({ data: { role_id: record.id, permission_id: permission.id } });
      }
      return record;
    }
    const auditor = await role(tenantId, "auditor", "fiscal_documents:read", "impound:read");
    const support = await role(tenantId, "support", "impound:read");
    const foreignAuditor = await role(otherTenantId, "auditor", "fiscal_documents:read", "impound:read");
    async function scopedUser(role: { id: string; key: string }, yard: { id: string; tenant_id: string }) {
      const email = `fiscal-${randomUUID()}@example.invalid`;
      const user = await prisma.user.create({ data: { tenant_id: yard.tenant_id, name: "Leitor fiscal", email, status: "active" } });
      await prisma.userRoleAssignment.create({ data: { tenant_id: yard.tenant_id, user_id: user.id, role_id: role.id } });
      await prisma.userAccessScope.create({ data: {
        tenant_id: yard.tenant_id, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id,
      } });
      return { user, token: await signAccessToken({ user_id: user.id, tenant_id: yard.tenant_id, email, roles: [role.key] }) };
    }
    const { token: inScope } = await scopedUser(auditor, firstYard);
    const { token: outsideYard } = await scopedUser(auditor, secondYard);
    const { token: outsideOrg } = await scopedUser(foreignAuditor, foreignYard);
    const { token: withoutPermission } = await scopedUser(support, firstYard);
    const server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(appPrisma), appPrisma)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes`;
      async function read(token: string, id = custodyProcess.id) {
        const response = await fetch(`${baseUrl}/${id}/nfse`, {
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() };
      }
      async function summary(token: string, yardId?: string) {
        const url = new URL("../impound-nfse/summary", `${baseUrl}/`);
        if (yardId) url.searchParams.set("yard_id", yardId);
        const response = await fetch(url, {
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() };
      }
      async function list(token: string, situation: string) {
        const response = await fetch(`${baseUrl}?queue=released&nfse_situation=${situation}`, {
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() };
      }

      const allowed = await read(inScope);
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      const { data } = allowed.body;
      assert.deepEqual([data.settledTotal, data.withNoteTotal, data.withoutNoteTotal, data.reconciled], ["848.02", "0.00", "934.44", false]);
      assert.equal(data.counts.to_issue, 1);
      assert.equal(data.counts.none, 1);
      assert.deepEqual(data.lines.map(({ description, releasePending }: { description: string; releasePending: boolean }) =>
        [description, releasePending]).sort(), [["Estadia", true], ["Serviço em aberto", false]]);
      assert.deepEqual(data.emission, { enabled: false, reason: "provider_not_configured" });

      assert.equal((await read(withoutPermission)).status, 403);
      const unknown = await read(inScope, randomUUID());
      assert.equal(unknown.status, 404);
      assert.deepEqual(await read(outsideYard), unknown);
      assert.deepEqual(await read(outsideOrg), unknown);
      assert.equal(await prisma.fiscalDocument.count({ where: { tenant_id: tenantId, process_id: custodyProcess.id } }), 0);

      const allowedSummary = await summary(inScope);
      assert.equal(allowedSummary.status, 200, JSON.stringify(allowedSummary.body));
      assert.deepEqual(allowedSummary.body.data.kpis.toIssue, { processes: 1, notes: 1 });
      assert.deepEqual(allowedSummary.body.data.kpis.stuckByYard, [{ yardId: firstYard.id, yardName: firstYard.name, notes: 0 }]);
      const emptySummary = await summary(outsideYard);
      assert.equal(emptySummary.status, 200, JSON.stringify(emptySummary.body));
      assert.deepEqual(emptySummary.body.data.kpis.toIssue, { processes: 0, notes: 0 });
      assert.deepEqual(emptySummary.body.data.kpis.stuckByYard, [{ yardId: secondYard.id, yardName: secondYard.name, notes: 0 }]);
      assert.equal((await summary(withoutPermission)).status, 403);
      const unknownYard = await summary(inScope, randomUUID());
      assert.equal(unknownYard.status, 404);
      assert.deepEqual(await summary(inScope, secondYard.id), unknownYard);
      assert.deepEqual(await summary(outsideOrg, firstYard.id), unknownYard);

      await t.test("T-31 · lista fiscal segue os escopos persistidos da ficha e do resumo", async () => {
        const page = await list(inScope, "to_issue");
        assert.equal(page.status, 200, JSON.stringify(page.body));
        assert.equal(page.body.pagination.total, allowedSummary.body.data.kpis.toIssue.processes);
        assert.equal(page.body.items[0].id, custodyProcess.id);
        assert.equal(page.body.items[0].nfse.worst, "to_issue");
        for (const token of [outsideYard, outsideOrg]) {
          const empty = await list(token, "to_issue");
          assert.equal(empty.status, 200, JSON.stringify(empty.body));
          assert.equal(empty.body.pagination.total, 0);
          assert.deepEqual(empty.body.items, []);
        }
        assert.equal((await list(withoutPermission, "to_issue")).status, 403);
      });

      await t.test("T-30 · histórico do resumo vem da trilha fiscal e dos instantes persistidos", async (seriesTest) => {
        const asOf = new Date("2026-12-12T15:00:00Z");
        seriesTest.mock.timers.enable({ apis: ["Date"], now: asOf });
        const seriesTenant = await organization({ immutableTrail: true });
        const tenant = { tenant_id: seriesTenant };
        const yard = await prisma.yard.create({ data: { ...tenant, branch_id: await insertFilialSql(prisma, seriesTenant), name: "Pátio das séries", address: "Rua Um", city_ibge_code: "3550308" } });
        const seriesAuditor = await role(seriesTenant, "auditor", "fiscal_documents:read", "impound:read");
        const { user, token } = await scopedUser(seriesAuditor, yard);
        const audit = { created_by: user.id, updated_by: user.id };
        const seriesProfile = await prisma.jurisdictionProfile.create({
          data: { ...tenant, name: "Perfil das séries", scope: "PUBLIC_AGREEMENT" },
        });
        const classification = await prisma.fiscalServiceClassification.create({
          data: { ...tenant, ...audit, service_code: "06.04", description: "Estadia" },
        });
        const tax = await prisma.fiscalTaxRule.create({
          data: { ...tenant, created_by: user.id, yard_id: yard.id, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS", rate_percent: 5, regime: "1" },
        });
        const issuer = await prisma.tenantFiscalSetting.create({
          data: { ...tenant, created_by: user.id, scope_type: "TENANT", issuer_document: "12345678000190",
            issuer_municipality_code: "3550308", dps_series: "00001", credential_secret_ref: "secret://fiscal/sintetico" },
        });

        async function release(releasedAt: Date, settledTotal: string) {
          const [process] = await prisma.$queryRaw<Array<{ id: string }>>`
            INSERT INTO impound_processes (
              tenant_id, profile_id, yard_id, origin_authority, status,
              vehicle_unidentified, unidentified_reason, entered_at, removal_document_number
            ) VALUES (
              ${seriesTenant}::uuid, ${seriesProfile.id}::uuid, ${yard.id}::uuid, 'Autoridade', 'RELEASED',
              true, 'Vistoria', ${releasedAt}, ${randomUUID()}
            ) RETURNING id
          `;
          assert.ok(process);
          await completedRelease(seriesTenant, process.id, releasedAt, settledTotal);
          return { id: process.id, releasedAt };
        }
        async function charge(process: Awaited<ReturnType<typeof release>>) {
          return prisma.processCharge.create({
            data: { ...tenant, process_id: process.id, kind: "ADDITIONAL", unit_amount: "25.00",
              total_amount: "25.00", settled_at: process.releasedAt },
          });
        }
        async function transition(documentId: string, at: Date, from: string, to: string) {
          await prisma.fiscalDocumentEvent.create({ data: {
            ...tenant, document_id: documentId, from_status: from, to_status: to,
            action: to === "PROCESSING" ? "dispatch" : "refresh", occurred_at: at,
          } });
        }
        async function note(process: Awaited<ReturnType<typeof release>>, issuedAt: Date, confirmedAt?: Date) {
          const entry = await charge(process);
          const document = await prisma.fiscalDocument.create({ data: {
            ...tenant, ...audit, process_id: process.id, yard_id: yard.id, charge_id: entry.id,
            status: confirmedAt ? "CONFIRMED" : "PROCESSING", issued_at: issuedAt, confirmed_at: confirmedAt,
            number: confirmedAt ? randomUUID() : null, created_at: issuedAt, total_amount: "25.00",
            recipient_role: "OWNER", recipient_snapshot: {}, service_snapshot: {},
            classification_id: classification.id, tax_rule_id: tax.id, issuer_setting_id: issuer.id,
            actor_id: user.id, client_action_id: randomUUID(), payload_digest: "synthetic", dispatch_state: "DONE",
          } });
          await transition(document.id, issuedAt, "DRAFT", "PROCESSING");
          return document.id;
        }

        const previous = await release(new Date("2026-11-09T12:00:00Z"), "25.00");
        const previousConfirmedAt = new Date("2026-11-10T12:00:00Z");
        const previousNote = await note(previous, previous.releasedAt, previousConfirmedAt);
        await transition(previousNote, previousConfirmedAt, "PROCESSING", "CONFIRMED");
        const current = await release(new Date("2026-12-06T12:00:00Z"), "125.00");
        const confirmedAt = new Date("2026-12-08T12:00:00Z");
        const confirmed = await note(current, new Date("2026-12-07T12:00:00Z"), confirmedAt);
        await note(current, new Date("2026-12-10T15:00:00Z"));
        await note(current, new Date("2026-12-12T14:00:00Z"));
        await note(current, new Date("2026-12-12T14:30:00Z"));
        await charge(current);

        const incomplete = await summary(token);
        assert.equal(incomplete.status, 200, JSON.stringify(incomplete.body));
        assert.equal(incomplete.body.data.sparklines.confirmedThisMonth[2], null, "Sem o evento, o ponto não é deduzido do documento atual");
        await transition(confirmed, confirmedAt, "PROCESSING", "CONFIRMED");
        const complete = await summary(token);
        assert.equal(complete.status, 200, JSON.stringify(complete.body));
        const result = complete.body.data;
        assert.deepEqual(result.sparklines, {
          toIssue: [1, 1, 1, 1, 1, 1, 1],
          processing: [0, 1, 0, 0, 1, 1, 2],
          stuck: [0, 0, 0, 0, 0, 0, 1],
          rejected: [0, 0, 0, 0, 0, 0, 0],
          unknown: [0, 0, 0, 0, 0, 0, 0],
          confirmedThisMonth: [0, 0, 1, 1, 1, 1, 1],
        });
        assert.deepEqual(result.trends, {
          toIssueWeekDelta: 1, processingToday: 2, rejectedShareOfMonthPct: 0, confirmedVsPreviousMonthPct: 0,
        });
        assert.equal(result.daily.length, 14);
        assert.deepEqual(result.daily[7], { date: "2026-12-06", releases: 1, confirmed: 0 });
        assert.deepEqual(result.daily[9], { date: "2026-12-08", releases: 0, confirmed: 1 });
        assert.deepEqual(result.leadTime, [
          { bucket: "same_day", count: 0 }, { bucket: "one_day", count: 0 },
          { bucket: "two_days", count: 1 }, { bucket: "three_plus", count: 0 },
        ]);
        assert.deepEqual(result.kpis.confirmedThisMonth, { processes: 1, notes: 1, amount: "25.00" });
        assert.deepEqual(result.kpis.processing, { processes: 1, notes: 2 });
        assert.deepEqual(result.kpis.stuck, { processes: 1, notes: 1 });
        assert.deepEqual(result.kpis.stuckByYard, [{ yardId: yard.id, yardName: yard.name, notes: 1 }]);
        assert.equal(result.kpis.lockedYards, 1);
        assert.deepEqual(result.monthSituation, [
          { situation: "confirmed", notes: 1 }, { situation: "processing", notes: 2 }, { situation: "stuck", notes: 1 },
        ]);
        assert.equal(result.monthConfirmedPct, 25);
        assert.equal(result.releasesWithNoteSharePct, 100);
        assert.equal(await prisma.fiscalDocument.count({ where: tenant }), 5);
        assert.equal(await prisma.fiscalDocumentEvent.count({ where: tenant }), 7);

        await seriesTest.test("T-28 · filtros da lista real contam os processos dos indicadores persistidos", async () => {
          const processingOnly = await release(new Date("2026-12-12T13:00:00Z"), "25.00");
          await note(processingOnly, new Date("2026-12-12T14:00:00Z"));
          const summaryResponse = await summary(token);
          assert.equal(summaryResponse.status, 200, JSON.stringify(summaryResponse.body));
          const { kpis } = summaryResponse.body.data;
          for (const [situation, indicator, expected] of [
            ["to_issue", "toIssue", [current.id]],
            ["processing", "processing", [current.id, processingOnly.id]],
            ["stuck", "stuck", [current.id]],
            ["rejected", "rejected", []],
            ["unknown", "unknown", []],
            ["confirmed_this_month", "confirmedThisMonth", [current.id]],
          ] as const) {
            const page = await list(token, situation);
            assert.equal(page.status, 200, JSON.stringify(page.body));
            assert.equal(page.body.pagination.total, kpis[indicator].processes, situation);
            assert.deepEqual(new Set(page.body.items.map(({ id }: { id: string }) => id)), new Set(expected), situation);
          }
          assert.deepEqual(kpis.toIssue, { processes: 1, notes: 1 });
        });
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
}
