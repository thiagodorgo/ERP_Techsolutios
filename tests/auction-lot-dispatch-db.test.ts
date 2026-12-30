// B-LEG-M06-09 (F1) — T-01 (atomicidade header/items/outbox) e T-10 (pátio/org alheios = 404 com zero escrita)
// sobre PostgreSQL real, com papel NOSUPERUSER NOBYPASSRLS (RLS FORCE de verdade) — ver B-O6R-01.
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { Jimp } from "jimp";

import { env } from "../src/config/env.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { issueLotLink } from "../src/modules/auction/auction-lot-link.js";
import { FakeAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import { createAuctioneerLinkRouter, PrismaAuctionLotPublicRepository } from "../src/modules/auction/auction-lot-public.routes.js";
import { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { createPortalApp } from "../src/portal-app.js";
import { zipEntries } from "./helpers/leilao-pacote-zip.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";
import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
  type OrgFixture,
} from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("auction-lot-dispatch-db requer DATABASE_URL");

const DOMAIN_TABLES = [
  "attachments",
  "impound_intake_inspections",
  "auction_lot_dispatch_items",
  "auction_lot_dispatch_outboxes",
  "auction_lot_dispatch_tokens",
  "auction_lot_dispatch_attempts",
  "auction_lot_dispatches",
  "auction_lots",
  "official_auctioneers",
  "auction_events",
  "impound_processes",
  "yards",
  "jurisdiction_profiles",
  "branches",
] as const;

async function cleanupDomain(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  if (tenantIds.length === 0) return;
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const tenantId of tenantIds) {
      for (const table of DOMAIN_TABLES) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
      }
    }
  });
}

type Counts = { dispatches: number; items: number; outboxes: number };

async function dispatchCounts(client: PrismaClient, tenantId: string, eventId: string): Promise<Counts> {
  return withTenantRls(client, tenantId, async (tx) => {
    const dispatches = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM auction_lot_dispatches WHERE event_id = $1::uuid`,
      eventId,
    );
    const items = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM auction_lot_dispatch_items i
        JOIN auction_lot_dispatches d ON d.id = i.dispatch_id
       WHERE d.event_id = $1::uuid`,
      eventId,
    );
    const outboxes = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM auction_lot_dispatch_outboxes o
        JOIN auction_lot_dispatches d ON d.id = o.dispatch_id
       WHERE d.event_id = $1::uuid`,
      eventId,
    );
    return {
      dispatches: dispatches[0]?.n ?? 0,
      items: items[0]?.n ?? 0,
      outboxes: outboxes[0]?.n ?? 0,
    };
  });
}

async function seedBranch(admin: PrismaClient, tenantId: string, code: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id`,
    tenantId, `Filial ${code}`, code,
  );
  return rows[0].id;
}

async function seedProfile(admin: PrismaClient, tenantId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id`,
    tenantId, `Perfil ${randomUUID().slice(0, 8)}`,
  );
  return rows[0].id;
}

async function seedProcess(admin: PrismaClient, tenantId: string, profileId: string): Promise<string> {
  const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio", address: "Rua A" } });
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified,
      unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
    tenantId, profileId, yard.id,
  );
  return rows[0].id;
}

async function seedEvent(admin: PrismaClient, tenantId: string, userId: string, branchId: string | null, name: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_events (tenant_id, branch_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3, now() + interval '10 day', 'DRAFT', 1, gen_random_uuid(), $4::uuid, $4::uuid) RETURNING id`,
    tenantId, branchId, name, userId,
  );
  return rows[0].id;
}

async function seedAuctioneer(admin: PrismaClient, tenantId: string, userId: string, name: string, email: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO official_auctioneers (tenant_id, name, email, created_by, updated_by)
     VALUES ($1::uuid, $2, $3, $4::uuid, $4::uuid) RETURNING id`,
    tenantId, name, email, userId,
  );
  return rows[0].id;
}

async function seedLot(admin: PrismaClient, tenantId: string, eventId: string, processId: string, userId: string, lotNumber: string): Promise<void> {
  await admin.$executeRawUnsafe(
    `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, lot_number, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4, $5::uuid, $5::uuid)`,
    tenantId, eventId, processId, lotNumber, userId,
  );
}

test("cópia usa a permissão efetiva persistente dentro do recorte", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await createOrgWithUser(admin, {
      name: "Org cópia persistente",
      slug: `lot-copy-${randomUUID().slice(0, 8)}`,
      email: `lot-copy-owner-${randomUUID().slice(0, 8)}@test.invalid`,
      password: "P@ssw0rd-copy",
    });
    orgs.push(org);
    const branchA = await seedBranch(admin, org.tenantId, `CA${randomUUID().slice(0, 4)}`);
    const branchB = await seedBranch(admin, org.tenantId, `CB${randomUUID().slice(0, 4)}`);
    const permission = await admin.permission.findUniqueOrThrow({ where: { key: "auction:send_lot" } });

    const addUser = async (
      label: string,
      roleKey: string,
      scope: "ORGANIZATION" | "BRANCH",
      branchId?: string,
      grantByRole = false,
    ) => {
      const assignedRole = await admin.role.findFirst({
        where: { key: roleKey, OR: [{ tenant_id: null }, { tenant_id: org.tenantId }] },
        orderBy: { tenant_id: "desc" },
      }) ?? await admin.role.create({
        data: { tenant_id: org.tenantId, key: roleKey, name: `Papel ${roleKey}`, scope: "tenant" },
      });
      if (grantByRole) {
        await admin.rolePermission.upsert({
          where: { role_id_permission_id: { role_id: assignedRole.id, permission_id: permission.id } },
          create: { role_id: assignedRole.id, permission_id: permission.id },
          update: {},
        });
      }
      const user = await admin.user.create({
        data: {
          tenant_id: org.tenantId,
          name: `Cópia ${label}`,
          email: `copy-${label}-${randomUUID().slice(0, 8)}@test.invalid`,
          status: "active",
        },
      });
      await admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: user.id, role_id: assignedRole.id } });
      await admin.userAccessScope.create({
        data: {
          tenant_id: org.tenantId,
          user_id: user.id,
          scope_type: scope,
          branch_id: scope === "BRANCH" ? branchId : null,
          created_by: org.userId,
          updated_by: org.userId,
        },
      });
      return user;
    };

    const expected: string[] = [];
    for (const roleKey of [
      "tenant_admin",
      "manager",
      "legacy_unit_manager",
      "legacy_unit_authority_manager",
      "legacy_yard_supervisor",
    ]) {
      const user = await addUser(roleKey, roleKey, "BRANCH", branchA, true);
      expected.push(user.email.toLowerCase());
    }

    const individual = await addUser("individual", "field_technician", "ORGANIZATION");
    await admin.userPermissionGrant.create({
      data: {
        tenant_id: org.tenantId,
        user_id: individual.id,
        permission_id: permission.id,
        effect: "allow",
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        reason: "teste de permissão efetiva",
        created_by: org.userId,
        updated_by: org.userId,
      },
    });
    expected.push(individual.email.toLowerCase());

    const denied = await addUser("denied", "manager", "ORGANIZATION");
    await admin.userPermissionGrant.create({
      data: {
        tenant_id: org.tenantId,
        user_id: denied.id,
        permission_id: permission.id,
        effect: "deny",
        reason: "teste deny vence",
        created_by: org.userId,
        updated_by: org.userId,
      },
    });

    const platform = await addUser("platform", "platform_admin", "ORGANIZATION");
    await admin.userPermissionGrant.create({
      data: {
        tenant_id: org.tenantId,
        user_id: platform.id,
        permission_id: permission.id,
        effect: "allow",
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        reason: "teste plataforma sem fonte org-role",
        created_by: org.userId,
        updated_by: org.userId,
      },
    });
    await addUser("other-branch", "manager", "BRANCH", branchB);

    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    assert.deepEqual(
      await repository.listAuthorizedCopyEmails(org.tenantId, branchA),
      expected.sort(),
      "cinco papéis + allow individual entram; deny, plataforma e outro pátio ficam fora",
    );
  } finally {
    for (const org of orgs) await admin.userPermissionGrant.deleteMany({ where: { tenant_id: org.tenantId } });
    for (const org of orgs) await admin.userAccessScope.deleteMany({ where: { tenant_id: org.tenantId } });
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});

test("segundo dispatch do mesmo par responde 409 sem escrita", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await createOrgWithUser(admin, {
      name: "Org T-01", slug: `b-m06-09-t01-${randomUUID().slice(0, 8)}`,
      email: `t01-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-T01",
    });
    orgs.push(org);

    const eventId = await seedEvent(admin, org.tenantId, org.userId, null, "Leilão T-01");
    const profileId = await seedProfile(admin, org.tenantId);
    const processId = await seedProcess(admin, org.tenantId, profileId);
    await seedLot(admin, org.tenantId, eventId, processId, org.userId, "0001");
    const auctioneerId = await seedAuctioneer(admin, org.tenantId, org.userId, "Leiloeiro T-01", "leiloeiro-t01@test.invalid");

    const repo = new PrismaAuctionLotDispatchRepository(role.client);
    const service = new AuctionLotDispatchService(repo, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const actor = { tenantId: org.tenantId, userId: org.userId };
    const first = await service.create(actor, eventId, { auctioneer_id: auctioneerId });
    assert.ok(first.id, "primeiro dispatch cria o cabeçalho");

    const count1 = await dispatchCounts(role.client, org.tenantId, eventId);
    assert.deepEqual(count1, { dispatches: 1, items: 1, outboxes: 1 }, "1 cabeçalho + 1 item + 1 outbox");

    // O índice de envio ativo do evento impede outro cabeçalho, item ou outbox.
    await assert.rejects(
      () => service.create(actor, eventId, { auctioneer_id: auctioneerId }),
      (error: unknown) => (error as { reason?: string; statusCode?: number }).reason === "lot_dispatch_already_exists"
        && (error as { statusCode?: number }).statusCode === 409,
      "segundo dispatch do mesmo par deve responder 409",
    );

    const count2 = await dispatchCounts(role.client, org.tenantId, eventId);
    assert.deepEqual(count2, { dispatches: 1, items: 1, outboxes: 1 }, "após a falha, zero linha nova");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});

test("B-LEG-M06-09 T-10 · pátio alheio e organização alheia respondem 404 sem escrita", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const orgA = await createOrgWithUser(admin, {
      name: "Org A T-10", slug: `b-m06-09-t10a-${randomUUID().slice(0, 8)}`,
      email: `t10a-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-T10",
    });
    const orgB = await createOrgWithUser(admin, {
      name: "Org B T-10", slug: `b-m06-09-t10b-${randomUUID().slice(0, 8)}`,
      email: `t10b-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-T10",
    });
    orgs.push(orgA, orgB);

    const branchX = await seedBranch(admin, orgA.tenantId, "X");
    const branchY = await seedBranch(admin, orgA.tenantId, "Y");
    const eventX = await seedEvent(admin, orgA.tenantId, orgA.userId, branchX, "Leilão pátio X");
    const auctioneerA = await seedAuctioneer(admin, orgA.tenantId, orgA.userId, "Leiloeiro A", "a-t10@test.invalid");

    const repo = new PrismaAuctionLotDispatchRepository(role.client);

    // Ator com escopo operacional restrito ao pátio Y: o evento vive no pátio X.
    const fakeReader = {
      async listByUserForTenant() {
        return [{ scope_type: "BRANCH", branch_id: branchY }];
      },
    };
    const service = new AuctionLotDispatchService(repo, fakeReader);

    const actorA = { tenantId: orgA.tenantId, userId: orgA.userId };

    await assert.rejects(
      () => service.create(actorA, eventX, { auctioneer_id: auctioneerA }),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
      "pátio alheio (ator no pátio Y, evento no pátio X) deve responder 404",
    );

    await assert.rejects(
      () => service.create({ tenantId: orgB.tenantId, userId: orgB.userId }, eventX, { auctioneer_id: auctioneerA }),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
      "organização alheia (evento da org A acessado pela org B) deve responder 404",
    );

    const after = await dispatchCounts(role.client, orgA.tenantId, eventX);
    assert.deepEqual(after, { dispatches: 0, items: 0, outboxes: 0 }, "zero escrita após os 404");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});

test("SENT só depois do aceite; erro com orçamento segue PENDING e esgotamento deixa FAILED", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await createOrgWithUser(admin, {
      name: "Org envio", slug: `lot-send-${randomUUID().slice(0, 8)}`,
      email: `lot-send-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-send",
    });
    orgs.push(org);
    const eventId = await seedEvent(admin, org.tenantId, org.userId, null, "Leilão envio");
    const auctioneerId = await seedAuctioneer(admin, org.tenantId, org.userId, "Leiloeiro envio", "leiloeiro-send@test.invalid");
    const dispatchRows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_lot_dispatches
         (tenant_id,event_id,auctioneer_id,recipient_email,status,artifact_ref,created_by,updated_by,artifact_sha256,artifact_bytes)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'leiloeiro-send@test.invalid','READY','opaque/v1.zip',$4::uuid,$4::uuid,$5,$6)
       RETURNING id`, org.tenantId, eventId, auctioneerId, org.userId, lotArtifactMetadata.artifact_sha256, lotArtifactMetadata.artifact_bytes,
    );
    const dispatchId = dispatchRows[0].id;
    const repository = new PrismaAuctionLotDispatchRepository(role.client);

    const service = new AuctionLotDispatchService(repository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const actor = { tenantId: org.tenantId, userId: org.userId };
    const [oldDispatch] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_lot_dispatches
        (tenant_id,event_id,auctioneer_id,recipient_email,status,created_by,updated_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'old@test.invalid','SUPERSEDED',$4::uuid,$4::uuid) RETURNING id`,
      org.tenantId, eventId, auctioneerId, org.userId,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO auction_lot_dispatch_attempts (tenant_id,dispatch_id,attempt_no,status,created_at)
       VALUES ($1::uuid,$2::uuid,1,'SENT','2026-01-01T00:00:00Z')`, org.tenantId, oldDispatch.id,
    );
    const initialList = await service.list(actor, eventId);
    assert.deepEqual(initialList.find((item) => item.id === dispatchId)?.attempts, []);
    assert.equal(initialList.find((item) => item.id === dispatchId)?.confirmedAt, null);

    const first = await createAttempt(repository, org.tenantId, org.userId, dispatchId, false);
    const successMailer = new FakeAuctionLotMailer();
    await createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: successMailer })(
      { attempt_id: first.attemptId }, job(org.tenantId, first.attemptId),
    );
    assert.equal(successMailer.messages.length, 1);
    assert.deepEqual(await attemptState(role.client, org.tenantId, dispatchId), { dispatch: "SENT", attempt: "SENT", activeTokens: 2 });

    const second = await createAttempt(repository, org.tenantId, org.userId, dispatchId, true);
    const failureMailer = new FakeAuctionLotMailer(new Error("smtp_rejected_550"));
    await assert.rejects(
      () => createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: failureMailer })(
        { attempt_id: second.attemptId }, job(org.tenantId, second.attemptId),
      ),
      /smtp_rejected_550/,
    );
    // Momento 1 — job(attempts=1, maxAttempts=3): ainda há orçamento de retentativa, então o erro
    // transitório NÃO finaliza: tentativa PENDING, despacho SENDING e os 2 links seguem válidos
    // (tokens não revogados) para a próxima execução do worker.
    assert.deepEqual(await attemptState(role.client, org.tenantId, dispatchId), { dispatch: "SENDING", attempt: "PENDING", activeTokens: 2 });
    // Momento 2 — última tentativa (attempts=2, maxAttempts=3): orçamento esgotado, o mesmo erro
    // transitório agora finaliza em FAILED com os links revogados.
    await assert.rejects(
      () => createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: failureMailer })(
        { attempt_id: second.attemptId }, { ...job(org.tenantId, second.attemptId), attempts: 2 },
      ),
      /smtp_rejected_550/,
    );
    assert.deepEqual(await attemptState(role.client, org.tenantId, dispatchId), { dispatch: "FAILED", attempt: "FAILED", activeTokens: 0 });
    const third = await createAttempt(repository, org.tenantId, org.userId, dispatchId, true);
    await createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: successMailer })(
      { attempt_id: third.attemptId }, job(org.tenantId, third.attemptId),
    );
    const confirmedAt = new Date("2026-02-03T04:05:06Z");
    await admin.$executeRawUnsafe(
      `UPDATE auction_lot_dispatches SET status='CONFIRMED', confirmed_at=$3 WHERE tenant_id=$1::uuid AND id=$2::uuid`,
      org.tenantId, dispatchId, confirmedAt,
    );
    const listed = await service.list(actor, eventId);
    const current = listed.find((item) => item.id === dispatchId)!;
    const previous = listed.find((item) => item.id === oldDispatch.id)!;
    assert.equal(current.confirmedAt?.toISOString(), confirmedAt.toISOString());
    assert.deepEqual(current.attempts!.map((attempt) => [attempt.attemptNo, attempt.status]), [[1, "SENT"], [2, "FAILED"], [3, "SENT"]]);
    assert.deepEqual(previous.attempts!.map((attempt) => [attempt.attemptNo, attempt.status]), [[1, "SENT"]]);
    assert.equal(previous.status, "SUPERSEDED");
    for (const attempt of current.attempts!) {
      assert.deepEqual(Object.keys(attempt).sort(), ["attemptNo", "completedAt", "createdAt", "startedAt", "status"]);
      assert.ok(attempt.createdAt);
      assert.ok(attempt.startedAt);
      assert.ok(attempt.completedAt);
    }
    const artifact = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRawUnsafe<Array<{ artifact_ref: string }>>(
      `SELECT artifact_ref FROM auction_lot_dispatches WHERE id=$1::uuid`, dispatchId,
    ));
    assert.equal(artifact[0].artifact_ref, "opaque/v1.zip", "falha SMTP não apaga o ZIP");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});

test("T-2812-EXP · GET autenticado usa a última tentativa sem alterar lote, recorte ou eventos", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  const [{ createApp }, { PrismaCoreSaasService }, { signAccessToken }, { prisma }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/auth/index.js"),
    import("../src/database/prisma.js"),
  ]);
  const admin = createPrismaClient(connectionString!);
  // Os imports do topo já leram o ambiente; no trabalho "backend" ele vem como memória.
  const { env } = await import("../src/config/env.js");
  const { resetAuctionLotDispatchRuntimeForTests } = await import("../src/modules/auction/auction.runtime.js");
  const persistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  resetAuctionLotDispatchRuntimeForTests();
  const server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
  const tenantIds: string[] = [];
  try {
    const tag = randomUUID();
    const org = await createOrgWithUser(admin, {
      name: "Leitura de lote", slug: tag, email: `${tag}@test.invalid`,
      password: "P@ssw0rd-read", roleKey: "tenant_admin",
    });
    const { tenantId, userId } = org;
    tenantIds.push(tenantId);
    await admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    const permission = await admin.permission.upsert({
      where: { key: "impound:read" },
      create: { key: "impound:read", description: "Leitura de pátio" },
      update: {},
    });
    await admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });

    const branchId = await seedBranch(admin, tenantId, "A");
    const profileId = await seedProfile(admin, tenantId);
    const eventId = await seedEvent(admin, tenantId, userId, branchId, "Leilão com reenvio");
    const auctioneerId = await seedAuctioneer(admin, tenantId, userId, "Leiloeiro", "leiloeiro@test.invalid");
    const audit = { tenant_id: tenantId, created_by: userId, updated_by: userId };
    const dispatchData = {
      ...audit, branch_id: branchId, event_id: eventId, auctioneer_id: auctioneerId,
      recipient_email: "leiloeiro@test.invalid",
    };
    const current = await admin.auctionLotDispatch.create({ data: { ...dispatchData, status: "SENT" } });
    const hidden = await admin.auctionLotDispatch.create({ data: { ...dispatchData, status: "SUPERSEDED" } });
    for (const [index, dispatch] of [current, hidden].entries()) {
      const processId = await seedProcess(admin, tenantId, profileId);
      const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId } });
      // Quem tem a filial vê todos os pátios dela; o lote fora do recorte fica num pátio de outra filial.
      const yardBranch = dispatch.id === current.id ? branchId : await seedBranch(admin, tenantId, "B");
      await admin.yard.update({ where: { id: process.yard_id! }, data: { branch_id: yardBranch } });
      await seedLot(admin, tenantId, eventId, processId, userId, String(index + 1));
      const lot = await admin.auctionLot.findFirstOrThrow({ where: { tenant_id: tenantId, process_id: processId } });
      await admin.auctionLotDispatchItem.create({
        data: { tenant_id: tenantId, dispatch_id: dispatch.id, lot_id: lot.id },
      });
      if (dispatch.id === current.id) {
        const actor = { ...audit, user_id: userId };
        await admin.userAccessScope.createMany({ data: [
          { ...actor, scope_type: "BRANCH", branch_id: branchId },
          { ...actor, scope_type: "YARD", yard_id: process.yard_id },
        ] });
      }
    }

    const where = { tenant_id: tenantId, dispatch_id: current.id };
    const attempt = (attemptNo: number) => admin.auctionLotDispatchAttempt.create({
      data: { ...where, attempt_no: attemptNo, status: "SENT" },
    });
    const addDeadline = (attemptId: string, kind: "CONFIRM" | "DOWNLOAD", expiresAt: Date) =>
      admin.auctionLotDispatchToken.create({
        data: { ...where, attempt_id: attemptId, kind, token_hash: randomUUID(), expires_at: expiresAt },
      });
    const expiredAt = new Date("2000-01-01T00:00:00.000Z");
    const future = new Date("2100-01-01T00:00:00.000Z");
    const first = await attempt(1);
    const firstConfirmation = await addDeadline(first.id, "CONFIRM", expiredAt);
    await addDeadline(first.id, "DOWNLOAD", future);
    await admin.auctionLotDispatchOutbox.create({
      data: { ...where, event_type: "auction.lot_dispatch.created", idempotency_key: `${current.id}:created` },
    });

    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: org.email, roles: ["tenant_admin"] });
    const baseUrl = await getBaseUrl(server);
    const snapshot = () => Promise.all([
      admin.auctionLotDispatch.findUniqueOrThrow({ where: { id: current.id } }),
      admin.auctionLotDispatchAttempt.findMany({ where, orderBy: { attempt_no: "asc" } }),
      admin.auctionLotDispatchToken.findMany({ where, orderBy: { id: "asc" } }),
      admin.auctionLotDispatchOutbox.findMany({ where, orderBy: { id: "asc" } }),
    ]);
    const read = async () => {
      const before = await snapshot();
      const response = await requestJson(baseUrl, `/api/v1/auction-events/${eventId}/lot-dispatches`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body.error));
      const items = response.body.items as Array<{
        id: string; status: string; confirmedAt: string | null;
        attempts: Array<{ attemptNo: number; status: string }>;
      }>;
      assert.deepEqual(items.map((item) => item.id), [current.id], "mantém o recorte por pátio");
      assert.deepEqual(Object.keys(items[0]).sort(), [
        "attempts", "auctioneerId", "confirmedAt", "createdAt", "downloadedAt", "eventId",
        "id", "itemCount", "missingPhotoLots", "recipientEmail", "status", "updatedAt",
      ]);
      assert.deepEqual(await snapshot(), before, "ler não altera o despacho, as tentativas, as chaves ou os eventos");
      return items[0];
    };

    assert.equal((await read()).status, "EXPIRED");
    await admin.auctionLotDispatchToken.update({ where: { id: firstConfirmation.id }, data: { revoked_at: new Date() } });
    const second = await attempt(2);
    await addDeadline(second.id, "DOWNLOAD", expiredAt);
    assert.equal((await read()).status, "SENT", "reenvio sem CONFIRM na última tentativa não herda a expiração anterior");
    const secondConfirmation = await addDeadline(second.id, "CONFIRM", future);
    const resent = await read();
    assert.equal(resent.status, "SENT", "reenvio usa o vencimento vigente da segunda tentativa");
    assert.deepEqual(resent.attempts.map(({ attemptNo, status }) => [attemptNo, status]), [[1, "SENT"], [2, "SENT"]]);

    const confirmedAt = new Date("2026-12-28T12:00:00.000Z");
    await admin.auctionLotDispatchToken.update({ where: { id: secondConfirmation.id }, data: { expires_at: expiredAt } });
    await admin.auctionLotDispatch.update({ where: { id: current.id }, data: { status: "CONFIRMED", confirmed_at: confirmedAt } });
    const confirmed = await read();
    assert.equal(confirmed.status, "CONFIRMED");
    assert.equal(confirmed.confirmedAt, confirmedAt.toISOString());
    assert.deepEqual(confirmed.attempts, resent.attempts);
  } finally {
    env.CORE_SAAS_PERSISTENCE = persistence;
    resetAuctionLotDispatchRuntimeForTests();
    await closeServer(server);
    await cleanupDomain(admin, tenantIds);
    await cleanupIdentityFixture(admin, tenantIds);
    await admin.$disconnect();
    await prisma.$disconnect();
  }
});

test("dispatch só fica READY com artefato verificado", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await createOrgWithUser(admin, {
      name: "Org preparo", slug: `lot-prepare-${randomUUID().slice(0, 8)}`,
      email: `lot-prepare-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-prepare",
    });
    orgs.push(org);
    const eventId = await seedEvent(admin, org.tenantId, org.userId, null, "Leilão preparo");
    const profileId = await seedProfile(admin, org.tenantId);
    const processId = await seedProcess(admin, org.tenantId, profileId);
    await seedLot(admin, org.tenantId, eventId, processId, org.userId, "0001");
    const auctioneerId = await seedAuctioneer(admin, org.tenantId, org.userId, "Leiloeiro preparo", "prepare@test.invalid");
    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    await admin.userAccessScope.create({
      data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId },
    });
    const service = new AuctionLotDispatchService(repository, {
      listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
    });
    const created = await service.create({ tenantId: org.tenantId, userId: org.userId }, eventId, { auctioneer_id: auctioneerId });
    await assert.rejects(
      () => withTenantRls(role.client, org.tenantId, (tx) => tx.$executeRaw`
        UPDATE auction_lot_dispatches SET missing_photo_lots = '{}'::jsonb
         WHERE tenant_id = ${org.tenantId}::uuid AND id = ${created.id}::uuid
      `),
      /auction_lot_dispatches_missing_photo_lots_array/,
    );
    let storedBytes = 0;
    const failingStore = {
      retention: "permanent" as const,
      put: async (input: { bytes: number }) => { storedBytes = input.bytes; return { ref: `${created.id}/v1.zip` }; },
      head: async () => { throw new Error("head_failed"); },
      open: async () => Readable.from([]),
      assertPermanentRetention: async () => undefined,
    };
    await assert.rejects(
      () => createAuctionLotDispatchPrepareJobHandler({ client: role.client, store: failingStore })(
        { dispatch_id: created.id }, prepareJob(org.tenantId, created.id),
      ),
      /head_failed/,
    );
    assert.ok(storedBytes > 0);
    assert.deepEqual(await dispatchArtifactState(role.client, org.tenantId, created.id), { status: "PREPARING", artifactRef: null });
    assert.equal((await service.list({ tenantId: org.tenantId, userId: org.userId }, eventId))[0]?.missingPhotoLots, null);

    const verifiedStore = { ...failingStore, head: async () => ({ bytes: storedBytes }) };
    await createAuctionLotDispatchPrepareJobHandler({ client: role.client, store: verifiedStore })(
      { dispatch_id: created.id }, prepareJob(org.tenantId, created.id),
    );
    assert.deepEqual(await dispatchArtifactState(role.client, org.tenantId, created.id), { status: "READY", artifactRef: `${created.id}/v1.zip` });
    assert.deepEqual((await service.list({ tenantId: org.tenantId, userId: org.userId }, eventId))[0]?.missingPhotoLots, ["0001"]);
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});

async function createAttempt(
  repository: PrismaAuctionLotDispatchRepository,
  tenantId: string,
  actorId: string,
  dispatchId: string,
  resend: boolean,
) {
  const now = new Date();
  const downloadId = randomUUID();
  const confirmId = randomUUID();
  const [download, confirm] = await Promise.all([
    issueLotLink({ tenantId, tokenId: downloadId, kind: "DOWNLOAD", now }),
    issueLotLink({ tenantId, tokenId: confirmId, kind: "CONFIRM", now }),
  ]);
  return repository.createSendAttempt({
    tenantId, dispatchId, actorId, senderEmail: "leilao@test.invalid", ccEmails: [], subject: "Lote",
    downloadToken: { id: downloadId, hash: download.nonceHash, expiresAt: download.expiresAt },
    confirmToken: { id: confirmId, hash: confirm.nonceHash, expiresAt: confirm.expiresAt },
    resend,
  });
}

function job(tenantId: string, attemptId: string) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), name: "auction.lot-dispatch.send" as const, payload: { attempt_id: attemptId },
    status: "processing" as const, attempts: 1, maxAttempts: 3, backoffMs: 1000,
    tenantId, correlationId: randomUUID(), runAfter: now, createdAt: now, updatedAt: now,
  };
}

function prepareJob(tenantId: string, dispatchId: string) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), name: "auction.lot-dispatch.prepare" as const, payload: { dispatch_id: dispatchId },
    status: "processing" as const, attempts: 1, maxAttempts: 3, backoffMs: 1000,
    tenantId, correlationId: randomUUID(), runAfter: now, createdAt: now, updatedAt: now,
  };
}

async function dispatchArtifactState(client: PrismaClient, tenantId: string, dispatchId: string) {
  const rows = await withTenantRls(client, tenantId, (tx) => tx.$queryRawUnsafe<Array<{ status: string; artifact_ref: string | null }>>(
    `SELECT status,artifact_ref FROM auction_lot_dispatches WHERE id=$1::uuid`, dispatchId,
  ));
  return { status: rows[0].status, artifactRef: rows[0].artifact_ref };
}

async function attemptState(client: PrismaClient, tenantId: string, dispatchId: string) {
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRawUnsafe<Array<{ dispatch: string; attempt: string; active_tokens: number }>>(
      `SELECT d.status AS dispatch,a.status AS attempt,
              (SELECT count(*)::int FROM auction_lot_dispatch_tokens t WHERE t.dispatch_id=d.id AND t.revoked_at IS NULL) AS active_tokens
         FROM auction_lot_dispatches d
         JOIN auction_lot_dispatch_attempts a ON a.dispatch_id=d.id
        WHERE d.id=$1::uuid ORDER BY a.attempt_no DESC LIMIT 1`, dispatchId,
    );
    return { dispatch: rows[0].dispatch, attempt: rows[0].attempt, activeTokens: rows[0].active_tokens };
  });
}

test("F7 ponta a ponta DB+HTTP: create -> prepare (foto EXIF6 >1600 + PNG) -> send (FakeMailer + CC escopo) -> download ZIP -> confirm POST único", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  let storageTenantDir: string | undefined;
  let portalServer: Server | undefined;
  try {
    const org = await createOrgWithUser(admin, {
      name: "Org F7 E2E", slug: `lot-f7-${randomUUID().slice(0, 8)}`,
      email: `actor-f7-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-f7",
      roleKey: "tenant_admin",
    });
    orgs.push(org);
    const branchA = await seedBranch(admin, org.tenantId, `FA${randomUUID().slice(0, 4)}`);
    const branchB = await seedBranch(admin, org.tenantId, `FB${randomUUID().slice(0, 4)}`);
    const sendPerm = await admin.permission.findUniqueOrThrow({ where: { key: "auction:send_lot" } });
    const managerRole = await admin.role.findFirst({ where: { key: "manager", OR: [{ tenant_id: null }, { tenant_id: org.tenantId }] }, orderBy: { tenant_id: "desc" } })
      ?? await admin.role.create({ data: { tenant_id: org.tenantId, key: "manager", name: "Gestor F7", scope: "tenant" } });
    await admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: managerRole.id, permission_id: sendPerm.id } },
      create: { role_id: managerRole.id, permission_id: sendPerm.id },
      update: {},
    });
    const copySameBranch = await admin.user.create({
      data: { tenant_id: org.tenantId, name: "Cópia Filial A", email: `copy-a-${randomUUID().slice(0, 8)}@test.invalid`, status: "active" },
    });
    const copyOtherBranch = await admin.user.create({
      data: { tenant_id: org.tenantId, name: "Cópia Filial B", email: `copy-b-${randomUUID().slice(0, 8)}@test.invalid`, status: "active" },
    });
    await admin.userRoleAssignment.createMany({
      data: [
        { tenant_id: org.tenantId, user_id: copySameBranch.id, role_id: managerRole.id },
        { tenant_id: org.tenantId, user_id: copyOtherBranch.id, role_id: managerRole.id },
      ],
    });
    const profileId = await seedProfile(admin, org.tenantId);
    const processId = await seedProcess(admin, org.tenantId, profileId);
    const proc = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId } });
    await admin.yard.update({ where: { id: proc.yard_id! }, data: { branch_id: branchA } });
    await admin.userAccessScope.createMany({
      data: [
        { tenant_id: org.tenantId, user_id: copySameBranch.id, scope_type: "BRANCH", branch_id: branchA, created_by: org.userId, updated_by: org.userId },
        { tenant_id: org.tenantId, user_id: copyOtherBranch.id, scope_type: "BRANCH", branch_id: branchB, created_by: org.userId, updated_by: org.userId },
      ],
    });

    // Fotos reais em disco local via impound_intake_inspections + attachments
    const tiff = Buffer.alloc(38, 0);
    tiff.write("II", 0, "ascii");
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(6, 18); // Orientation 6 (90 CW)
    const exifBody = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(2 + exifBody.length) >> 8, (2 + exifBody.length) & 0xff]), exifBody]);
    const bigRaw = await new Jimp({ width: 1200, height: 2400, color: 0x336699ff }).getBuffer("image/jpeg", { quality: 85 });
    const bigExifJpeg = Buffer.concat([bigRaw.subarray(0, 2), app1, bigRaw.subarray(2)]);
    const smallPng = await new Jimp({ width: 320, height: 240, color: 0x229944ff }).getBuffer("image/png");

    const storageBase = path.resolve(process.cwd(), env.CHECKLIST_STORAGE_LOCAL_DIR);
    storageTenantDir = path.join(storageBase, org.tenantId);
    const inspectionRows = await withTenantRls(role.client, org.tenantId, async (tx) => {
      const [ins] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
        VALUES (${org.tenantId}::uuid, ${processId}::uuid, now(), 'Bom', 'Original', 'Bons', 'nenhum', 'nenhum', 'ABSENT', now(), ${org.userId}::uuid)
        RETURNING id
      `;
      const key1 = path.posix.join(org.tenantId, ins.id, "foto1.jpg");
      const key2 = path.posix.join(org.tenantId, ins.id, "foto2.png");
      await mkdir(path.dirname(path.join(storageBase, key1)), { recursive: true });
      await writeFile(path.join(storageBase, key1), bigExifJpeg);
      await writeFile(path.join(storageBase, key2), smallPng);
      await tx.$executeRaw`
        INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, file_name, content_type, size_bytes, storage_provider, storage_key, status, metadata, created_at)
        VALUES
          (${org.tenantId}::uuid, 'impound_intake_inspection', ${ins.id}::uuid, ${`local://checklist-attachments/${key1}`}, 'foto1.jpg', 'image/jpeg', ${bigExifJpeg.length}, 'local', ${key1}, 'stored', '{}'::jsonb, now() - interval '1 minute'),
          (${org.tenantId}::uuid, 'impound_intake_inspection', ${ins.id}::uuid, ${`local://checklist-attachments/${key2}`}, 'foto2.png', 'image/png', ${smallPng.length}, 'local', ${key2}, 'stored', '{}'::jsonb, now())
      `;
      return [ins];
    });
    assert.equal(inspectionRows.length, 1);

    const eventId = await seedEvent(admin, org.tenantId, org.userId, branchA, "Leilão F7 E2E");
    await seedLot(admin, org.tenantId, eventId, processId, org.userId, "0001");
    const [lot] = await admin.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id::text FROM auction_lots WHERE event_id=$1::uuid`, eventId);
    const auctioneerId = await seedAuctioneer(admin, org.tenantId, org.userId, "Leiloeiro F7", "leiloeiro-f7@test.invalid");

    const artifacts = new Map<string, Buffer>();
    const store = {
      retention: "permanent" as const,
      put: async (input: { dispatchId: string; version: number; filePath: string }) => {
        const ref = `${input.dispatchId}/v${input.version}.zip`;
        artifacts.set(ref, await readFile(input.filePath));
        return { ref };
      },
      head: async (location: { ref: string }) => {
        const buf = artifacts.get(location.ref);
        if (!buf) throw new Error("missing");
        return { bytes: buf.length };
      },
      open: async (location: { ref: string }) => {
        const buf = artifacts.get(location.ref);
        if (!buf) throw new Error("missing");
        return Readable.from([buf]);
      },
      assertPermanentRetention: async () => undefined,
    };

    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    const scopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
    const service = new AuctionLotDispatchService(repository, scopeReader);
    const actor = { tenantId: org.tenantId, userId: org.userId };
    const created = await service.create(actor, eventId, { auctioneer_id: auctioneerId });

    await createAuctionLotDispatchPrepareJobHandler({ client: role.client, store, accessScopes: scopeReader })(
      { dispatch_id: created.id }, prepareJob(org.tenantId, created.id),
    );
    const ccEmails = await repository.listAuthorizedCopyEmails(org.tenantId, branchA);
    assert.ok(ccEmails.includes(copySameBranch.email.toLowerCase()), "cópia autorizada da mesma filial incluída");
    assert.equal(ccEmails.includes(copyOtherBranch.email.toLowerCase()), false, "outra filial excluída");

    const dlId = randomUUID();
    const cfId = randomUUID();
    const now = new Date();
    const [dlToken, cfToken] = await Promise.all([
      issueLotLink({ tenantId: org.tenantId, tokenId: dlId, kind: "DOWNLOAD", now }),
      issueLotLink({ tenantId: org.tenantId, tokenId: cfId, kind: "CONFIRM", now }),
    ]);
    const attempt = await repository.createSendAttempt({
      tenantId: org.tenantId, dispatchId: created.id, actorId: org.userId,
      senderEmail: "leilao@test.invalid", ccEmails, subject: "Lote F7 E2E",
      downloadToken: { id: dlId, hash: dlToken.nonceHash, expiresAt: dlToken.expiresAt },
      confirmToken: { id: cfId, hash: cfToken.nonceHash, expiresAt: cfToken.expiresAt },
      resend: false,
    });

    const mailer = new FakeAuctionLotMailer();
    await createAuctionLotDispatchSendJobHandler({ client: role.client, store, mailer })(
      { attempt_id: attempt.attemptId }, job(org.tenantId, attempt.attemptId),
    );
    assert.equal(mailer.messages.length, 1);
    assert.equal(mailer.messages[0].to, "leiloeiro-f7@test.invalid");
    assert.deepEqual(mailer.messages[0].cc, ccEmails);

    const links = [...mailer.messages[0].text.matchAll(/\/portal\/v1\/auctioneer\/links\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
    assert.equal(links.length, 2, "e-mail traz os 2 links opacos");

    const app = createPortalApp({ auctioneerRouter: createAuctioneerLinkRouter(new PrismaAuctionLotPublicRepository(role.client), store) });
    portalServer = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => portalServer!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(portalServer.address() as AddressInfo).port}`;

    // Download via HTTP + conferência do ZIP real com fotos 1600px sem EXIF e SHA-256
    assert.equal((await fetch(`${baseUrl}/portal/v1/auctioneer/links/${links[0]}`)).status, 200);
    const dlRes = await fetch(`${baseUrl}/portal/v1/auctioneer/links/${links[0]}/download`, { method: "POST" });
    assert.equal(dlRes.status, 200);
    const zipBytes = Buffer.from(await dlRes.arrayBuffer());
    const [dispatchAfterPrepare] = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRawUnsafe<Array<{ artifact_sha256: string }>>(
      `SELECT artifact_sha256 FROM auction_lot_dispatches WHERE id=$1::uuid`, created.id,
    ));
    assert.equal(createHash("sha256").update(zipBytes).digest("hex"), dispatchAfterPrepare.artifact_sha256);

    const entries = zipEntries(zipBytes);
    const dirPrefix = `0001-${lot.id.replaceAll("-", "").slice(0, 8)}`;
    const photo1 = entries.get(`${dirPrefix}/fotos/001.jpg`)!;
    const photo2 = entries.get(`${dirPrefix}/fotos/002.jpg`)!;
    assert.equal(photo1.includes(Buffer.from("Exif\0\0")), false);
    const img1 = await Jimp.read(photo1);
    const img2 = await Jimp.read(photo2);
    assert.deepEqual([img1.width, img1.height], [1600, 800]);
    assert.deepEqual([img2.width, img2.height], [320, 240]);
    assert.match(entries.get("indice.csv")!.toString("utf8"), new RegExp(`^0001;${lot.id.replaceAll("-", "").slice(0, 8)};`, "m"));

    // Confirmação via HTTP: GET /confirm 404, POST único grava CONFIRMED + downloadedAt + IP
    assert.equal((await fetch(`${baseUrl}/portal/v1/auctioneer/links/${links[1]}/confirm`, { method: "GET" })).status, 404);
    assert.equal((await fetch(`${baseUrl}/portal/v1/auctioneer/links/${links[1]}/confirm`, { method: "POST" })).status, 200);
    assert.equal((await fetch(`${baseUrl}/portal/v1/auctioneer/links/${links[1]}/confirm`, { method: "POST" })).status, 200);

    const listed = await service.list(actor, eventId);
    assert.equal(listed[0]?.status, "CONFIRMED");
    assert.ok(listed[0]?.downloadedAt instanceof Date);
    assert.ok(listed[0]?.confirmedAt instanceof Date);
    const [confirmed] = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRawUnsafe<Array<{ confirmed_ip_prefix: string | null }>>(
      `SELECT confirmed_ip_prefix FROM auction_lot_dispatches WHERE id=$1::uuid`, created.id,
    ));
    assert.equal(confirmed?.confirmed_ip_prefix, "127.0.0.0/24");
  } finally {
    if (portalServer) await new Promise<void>((resolve) => portalServer!.close(() => resolve()));
    if (storageTenantDir) await rm(storageTenantDir, { recursive: true, force: true });
    for (const org of orgs) await admin.userAccessScope.deleteMany({ where: { tenant_id: org.tenantId } });
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});
