import assert from "node:assert/strict";
import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { AUCTION_PICKUP_EXPORT_PERMISSION, AuctionPickupExportJobs, createAuctionPickupExportAuthorization, recordPrismaAuctionPickupExport } from "../src/modules/auction/auction-pickup-report.jobs.js";
import { PrismaAuctionPickupReportRepository } from "../src/modules/auction/auction-pickup-report.repository.js";
import { AuctionPickupReportService } from "../src/modules/auction/auction-pickup-report.service.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { ExportJobStore } from "../src/modules/reports/report.export-jobs.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const pickupDate = new Date("2026-07-15T15:00:00.000Z");
const purpose = "auction_pickup_export";
const ownerNames = ["Pessoa Alfa", "Pessoa Beta"] as const;

test("T-ADB09b — arquivo, trilha agregada e uma trilha individual por proprietário", {
  skip: databaseUrl ? false : "DATABASE_URL do PostgreSQL de teste é necessária.",
}, async () => {
  const admin = createPrismaClient(databaseUrl!);
  let role: EphemeralRole | undefined;
  try {
    const { actor, owners } = await seedPickups(admin);
    role = await createEphemeralRole(admin, databaseUrl!);
    const { client } = role;
    const report = new AuctionPickupReportService(
      new PrismaAuctionPickupReportRepository(client),
      new RlsUserAccessScopeRepository(client),
    );
    let authorizedActor = actor;
    let scheduled: (() => Promise<void>) | undefined;
    let failLastPersonalWrite = false;
    let recordingFailure: unknown;
    const store = new ExportJobStore();
    const jobs = new AuctionPickupExportJobs(report, {
      async resolve() { return { actor: authorizedActor, key: "exportacao-teste" }; },
    }, async (event) => {
      try {
        const personalPartyIds = failLastPersonalWrite ? [owners[0], randomUUID()] : event.personalPartyIds;
        await recordPrismaAuctionPickupExport(client, { ...event, personalPartyIds });
      } catch (error) {
        recordingFailure = error;
        throw error;
      }
      assert.equal(store.get(event.jobId, actor, "auction_pickups")?.status, "queued");
      assert.equal(store.get(event.jobId, actor, "auction_pickups")?.file, undefined);
    }, store, { schedule(task) { scheduled = task; } });

    const query = { released_from: "2026-07-15", released_to_exclusive: "2026-07-16", sort: "plate", order: "asc" };
    const actorWithoutPersonal = { ...actor, permissions: actor.permissions.filter((permission) => permission !== "parties:read_personal") };

    async function run(format: "csv" | "xlsx" | "pdf", filters = query, showChassis = false) {
      const { jobId } = await jobs.requestExport(authorizedActor, filters, format, { showChassis });
      const task = scheduled;
      assert.ok(task);
      scheduled = undefined;
      await task();
      return { jobId, result: await jobs.getExport(authorizedActor, jobId) };
    }

    const { jobId, result } = await run("pdf");
    assert.ok(result?.status === "ready");
    assert.equal(result.file.rowCount, 3);
    const pdf = result.file.body.toString("latin1");
    for (const name of ownerNames) {
      assert.ok(pdf.includes(pdfCell(name)));
    }
    assert.ok(!pdf.includes(pdfCell("P000004")));
    const event = await aggregate(jobId);
    assert.equal(event?.actor_user_id, actor.userId);
    assert.deepEqual(event?.metadata, {
      source: "current", format: "pdf", record_count: 3, money_restricted: false, personal_data: true,
      yard_id: null, branch_id: null, released_from: "2026-07-15T03:00:00.000Z",
      released_to_exclusive: "2026-07-16T03:00:00.000Z", plate_filtered: false, dfe_filtered: false,
      status: "all", sort: "plate", order: "asc",
    });
    assert.deepEqual(await personalReads(), [...owners].sort().map((partyId) => ({
      party_id: partyId, actor_id: actor.userId, field_class: "PERSONAL_DATA", purpose,
    })));

    for (const format of ["csv", "xlsx"] as const) {
      const exported = await run(format);
      assert.ok(exported.result?.status === "ready");
      assert.equal(exported.result.file.rowCount, 3);
      const body = exported.result.file.body.toString("utf8");
      assert.match(body, /P000001/);
      assert.match(body, /P000003/);
      assert.doesNotMatch(body, /P000004|Pessoa Alfa|Pessoa Beta/);
      assert.match(body, /3210\.40/);
      assert.match(body, /9631\.20/);
      await assertAnonymousTrail(exported.jobId);
    }

    for (const variant of ["chassis", "restricted", "empty"] as const) {
      authorizedActor = variant === "restricted"
        ? { ...actorWithoutPersonal, permissions: actorWithoutPersonal.permissions.filter((permission) => permission !== "reports:money:read") }
        : actor;
      const exported = await run("pdf", variant === "empty"
        ? { ...query, released_from: "2026-07-17", released_to_exclusive: "2026-07-18" } : query, variant === "chassis");
      assert.ok(exported.result?.status === "ready");
      assert.equal(exported.result.file.rowCount, variant === "empty" ? 0 : 3);
      const body = exported.result.file.body.toString("latin1");
      for (const name of ownerNames) assert.ok(!body.includes(pdfCell(name)));
      assert.ok(!body.includes(pdfCell("3210.40")));
      await assertAnonymousTrail(exported.jobId);
      assert.equal((await personalReads()).length, 2);
    }

    authorizedActor = actor;
    failLastPersonalWrite = true;
    const failed = await run("pdf");
    assert.deepEqual(failed.result, { status: "failed" });
    assert.equal((recordingFailure as { code?: string })?.code, "P2003");
    assert.equal(store.get(failed.jobId, actor, "auction_pickups")?.file, undefined);
    assert.equal(await aggregate(failed.jobId), null);
    assert.equal((await personalReads()).length, 2);
    authorizedActor = actorWithoutPersonal;
    assert.equal(await jobs.getExport(actor, jobId), null);

    function aggregate(job: string) {
      return withTenantRls(client, actor.tenantId, (tx) => tx.auditLog.findFirst({
        where: { tenant_id: actor.tenantId, action: purpose, entity_id: job },
      }));
    }

    async function assertAnonymousTrail(job: string) {
      const trail = await aggregate(job);
      assert.ok(trail?.metadata && typeof trail.metadata === "object" && "personal_data" in trail.metadata);
      assert.equal(trail.metadata.personal_data, false);
      assert.doesNotMatch(JSON.stringify(trail.metadata), /Pessoa Alfa|Pessoa Beta/);
    }

    function personalReads() {
      return withTenantRls(client, actor.tenantId, (tx) => tx.partyDataAccessLog.findMany({
        where: { tenant_id: actor.tenantId, purpose },
        select: { party_id: true, actor_id: true, field_class: true, purpose: true },
        orderBy: { party_id: "asc" },
      }));
    }
  } finally {
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});

test("T-0606-EXPORT-ADB · migração concede só aos administradores e a vigência individual governa o trabalho", {
  skip: databaseUrl ? false : "DATABASE_URL do PostgreSQL de teste é necessária.",
}, async () => {
  const client = createPrismaClient(databaseUrl!);
  try {
    // O banco compartilhado pode receber os papéis depois do deploy, sem as concessões da migração.
    await provisionMigrationGrants(client, ["super_admin", "tenant_admin"],
      grantStatements("20270110140100_grant_auction_pickup_report_export"));
    const permission = await client.permission.findUniqueOrThrow({
      where: { key: AUCTION_PICKUP_EXPORT_PERMISSION },
      include: { role_permissions: { include: { role: true } } },
    });
    const administrators = await client.role.findMany({
      where: { tenant_id: null, key: { in: ["platform_admin", "super_admin", "tenant_admin"] } },
      select: { id: true },
    });
    assert.deepEqual(permission.role_permissions.map(({ role_id }) => role_id).sort(), administrators.map(({ id }) => id).sort());
    const { actor } = await seedPickups(client);
    const report = new AuctionPickupReportService(new PrismaAuctionPickupReportRepository(client), new RlsUserAccessScopeRepository(client));
    const page = await report.list(actor, { plate: "P000001" });
    assert.equal(page.items[0].collector_name, "P. A.");
    const jobsToRun: Array<() => Promise<void>> = [];
    const jobs = new AuctionPickupExportJobs(
      report,
      createAuctionPickupExportAuthorization(createPersistentAuthorizationResolver(client)),
      (event) => recordPrismaAuctionPickupExport(client, event),
      new ExportJobStore(),
      { schedule(task) { jobsToRun.push(task); } },
    );
    const query = { released_from: "2026-07-15", released_to_exclusive: "2026-07-16" };
    const grant = (permissionId: string) => withTenantRls(client, actor.tenantId, (tx) => tx.userPermissionGrant.create({
      data: {
        tenant_id: actor.tenantId, user_id: actor.userId, permission_id: permissionId,
        effect: "allow", reason: "Prova de autorização persistida",
        starts_at: new Date(0), expires_at: new Date("2099-01-01T00:00:00Z"),
        created_by: actor.userId, updated_by: actor.userId,
      },
    }));
    for (const key of ["impound:read", "screen:patios.auctions"]) {
      const entry = await client.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
      await grant(entry.id);
    }
    await assert.rejects(jobs.requestExport(actor, query, "csv"), { statusCode: 403 });
    assert.equal(jobsToRun.length, 0);

    const individual = await grant(permission.id);
    await assert.rejects(jobs.requestExport(actor, { ...query, yard_id: randomUUID() }, "csv"), { statusCode: 404 });
    const { jobId } = await jobs.requestExport(actor, query, "csv");
    const work = jobsToRun.shift();
    assert.ok(work);
    await work();
    const result = await jobs.getExport(actor, jobId);
    assert.ok(result?.status === "ready");
    assert.equal(result.file.rowCount, 3);

    const queued = await jobs.requestExport(actor, query, "csv");
    await withTenantRls(client, actor.tenantId, (tx) => tx.userPermissionGrant.update({
      where: { tenant_id_id: { tenant_id: actor.tenantId, id: individual.id } },
      data: { revoked_at: new Date() },
    }));
    assert.equal(await jobs.getExport(actor, jobId), null);
    await assert.rejects(jobs.requestExport(actor, query, "csv"), { statusCode: 403 });
    const revokedWork = jobsToRun.shift();
    assert.ok(revokedWork);
    await revokedWork();
    const queuedTrailCount = await withTenantRls(client, actor.tenantId, (tx) => tx.auditLog.count({
      where: { tenant_id: actor.tenantId, action: purpose, entity_id: queued.jobId },
    }));
    assert.equal(queuedTrailCount, 0);
  } finally {
    await client.$disconnect();
  }
});

function pdfCell(value: string): string {
  return "<" + Buffer.from(value, "latin1").toString("hex") + "> Tj";
}

async function seedPickups(client: PrismaClient) {
  const tenant = await client.tenant.create({ data: { name: "Exportação de teste", slug: `export-teste-${randomUUID()}` } });
  const tenantId = tenant.id;
  return withTenantRls(client, tenantId, async (tx) => {
    const user = await tx.user.create({
      data: { tenant_id: tenantId, name: "Consulta", email: `${randomUUID()}@example.invalid`, status: "active" },
    });
    // Papel sem concessões próprias: a vigência medida é a da permissão individual.
    const reader = await tx.role.create({ data: {
      tenant_id: tenantId, key: "auditor", name: "Consulta", scope: "tenant",
    } });
    await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: reader.id } });
    const actor: AuthenticatedActor = {
      tenantId, userId: user.id, roles: ["auditor"],
      permissions: ["impound:read", "screen:patios.auctions", "parties:read_personal", "reports:money:read"],
      explicitPermissions: true,
    };
    await tx.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial de teste", code: "A" } });
    const yard = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" },
    });
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
      VALUES (${tenantId}::uuid, 'Autoridade de teste', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb)
      RETURNING id`;
    const parties = await Promise.all(ownerNames.map((name) => tx.party.create({
      data: { tenant_id: tenantId, kind: "PERSON", display_name: name, document_type: "NONE", identity_confidence: "CONFIRMED", is_active: true },
    })));
    for (const sequence of [1, 2, 3, 4]) {
      const owner = parties[sequence <= 2 ? 0 : 1];
      const plate = "P" + String(sequence).padStart(6, "0");
      const pickedUpAt = sequence === 4 ? new Date("2026-07-16T15:00:00.000Z") : pickupDate;
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes
          (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_plate, owner_name, status, entered_at)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, ${branch.id}::uuid, 'Autoridade', ${plate},
          ${owner.display_name}, 'TRANSFERRED_OUT', '2026-01-01T15:00:00Z')
        RETURNING id`;
      const common = { tenant_id: tenantId, process_id: process.id };
      const [winner, collector] = await Promise.all(["AUCTION_WINNER", "RECIPIENT", "OWNER"].map((role) =>
        tx.processPartyRole.create({ data: { ...common, role, party_id: owner.id, snapshot: { displayName: owner.display_name }, source: "MANUAL" } })));
      const auth = await tx.auctionPickupAuthorization.create({ data: {
        ...common, sold_round: 1, winner_party_id: owner.id, winner_role_id: winner.id,
        collector_party_id: owner.id, collector_role_id: collector.id, party_snapshot: { collector: { displayName: owner.display_name } },
        transport_snapshot: { modality: "TOWED" }, restriction_alerts_snapshot: [], authorized_by: user.id,
        authorized_at: new Date("2026-07-13T15:00:00.000Z"), term_template_version: "auction-pickup-v1",
      } });
      await tx.auctionAttempt.create({ data: { ...common, round_number: 1, outcome: "SOLD", sold_amount: "3210.40", lot_number: "01" } });
      const exit = await tx.processExit.create({ data: {
        ...common, kind: "AUCTION_PICKUP", destination_type: "AUCTION_WINNER", destination_label: "Arrematante",
        exit_at: pickedUpAt, recorded_at: new Date("2026-07-18T15:00:00.000Z"), created_by: user.id,
      } });
      await tx.auctionPickup.create({ data: {
        ...common, authorization_id: auth.id, process_exit_id: exit.id, picked_up_by_party_id: owner.id,
        picked_up_at: pickedUpAt, recorded_by: user.id, term_template_version: "auction-pickup-v1",
      } });
    }
    return { actor, owners: parties.map((party) => party.id) };
  });
}
