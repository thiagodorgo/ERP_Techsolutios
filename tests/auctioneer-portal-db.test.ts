import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { PrismaAuctioneerPortalRepository } from "../src/modules/auction/auctioneer-portal.repository.js";
import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { PrismaAuctioneerPortalAccessRepository } from "../src/modules/letter-cadastros/auctioneer-portal-access.repository.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type OrgFixture } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("auctioneer portal db requer DATABASE_URL");

const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const IP_HASH = "origem-sintetica";

type Fixture = {
  readonly admin: PrismaClient;
  readonly org: OrgFixture;
  readonly other: OrgFixture;
  readonly portal: PrismaAuctioneerPortalRepository;
  readonly access: PrismaAuctioneerPortalAccessRepository;
};

test("a chave alcança só o lote enviado ao leiloeiro dela, dentro da organização dela", async () => {
  await withFixture(async ({ admin, org, other, portal, access }) => {
    const mine = await auctioneer(admin, org);
    const colleague = await auctioneer(admin, org);
    const foreign = await auctioneer(admin, other);
    const sent = await dispatch(admin, org, mine, "SENT");
    const ready = await dispatch(admin, org, mine, "READY");
    const cancelled = await dispatch(admin, org, mine, "SENT", true);
    const colleagues = await dispatch(admin, org, colleague, "SENT");
    const foreigns = await dispatch(admin, other, foreign, "SENT");
    const key = await issue(access, org, mine);
    const use = { keyId: key, ipHash: IP_HASH };

    assert.deepEqual((await portal.listDispatches(org.tenantId, key)).map(({ id }) => id), [sent.id]);
    assert.deepEqual(await portal.findPackage(org.tenantId, key, sent.id),
      { artifactRef: "artifact.zip", eventId: sent.eventId, version: 1 });

    for (const [label, target] of Object.entries({ ready, cancelled, colleagues, foreigns })) {
      assert.equal(await portal.findPackage(org.tenantId, key, target.id), undefined, `${label}: pacote`);
      assert.equal(await portal.recordDownload(org.tenantId, use, target.id), false, `${label}: baixa`);
      assert.equal(await portal.confirm(org.tenantId, use, target.id, "192.0.2.0/24"), false, `${label}: confirmação`);
    }
    assert.equal(await portal.findKey(other.tenantId, key), undefined, "a chave não existe na outra organização");
    assert.deepEqual(await portal.listDispatches(other.tenantId, key), []);
    assert.equal(await access.read(other.tenantId, mine), null);
    assert.equal(await access.revoke({ tenantId: other.tenantId, userId: other.userId, auctioneerId: mine, reason: "Teste" }), "not_found");
    assert.deepEqual(await accessRows(admin, org), [], "recusa não vira baixa nem confirmação");
    const untouched = await admin.$queryRaw<Array<{ total: number }>>`
      SELECT count(*)::int AS total FROM auction_lot_dispatches
       WHERE tenant_id IN (${org.tenantId}::uuid, ${other.tenantId}::uuid) AND confirmed_at IS NOT NULL
    `;
    assert.equal(untouched[0]!.total, 0);
  });
});

test("emissões simultâneas deixam uma só chave vigente e a anterior para na hora", async () => {
  await withFixture(async ({ admin, org, portal, access }) => {
    const id = await auctioneer(admin, org);
    await dispatch(admin, org, id, "SENT");
    const keys = await Promise.all([HASH, OTHER_HASH, HASH].map((hash) => issue(access, org, id, hash)));
    const rows = await admin.$queryRaw<Array<{ id: string; current: boolean; explained: boolean }>>`
      SELECT id::text, revoked_at IS NULL AS current, revoke_reason IS NOT NULL AS explained
        FROM auctioneer_portal_keys WHERE tenant_id=${org.tenantId}::uuid AND auctioneer_id=${id}::uuid
    `;
    assert.equal(rows.length, 3);
    const current = rows.filter((row) => row.current);
    assert.equal(current.length, 1);
    assert.ok(rows.every((row) => row.current !== row.explained), "a chave trocada guarda o motivo");
    for (const key of keys) {
      const alive = key === current[0]!.id;
      assert.equal((await portal.findKey(org.tenantId, key))!.live, alive);
      assert.equal((await portal.listDispatches(org.tenantId, key)).length, alive ? 1 : 0);
    }
  });
});

test("chave cancelada, vencida ou de leiloeiro inativo não lista, não baixa e não confirma", async () => {
  await withFixture(async ({ admin, org, portal, access }) => {
    const end: Record<string, (auctioneerId: string, key: string) => Promise<unknown>> = {
      cancelada: (auctioneerId) => access.revoke({ tenantId: org.tenantId, userId: org.userId, auctioneerId, reason: "Contrato encerrado" }),
      vencida: (_auctioneerId, key) => admin.$executeRaw`
        UPDATE auctioneer_portal_keys SET created_at=now() - interval '2 days', expires_at=now() - interval '1 second'
         WHERE tenant_id=${org.tenantId}::uuid AND id=${key}::uuid`,
      inativo: (auctioneerId) => admin.$executeRaw`
        UPDATE official_auctioneers SET status='INACTIVE'
         WHERE tenant_id=${org.tenantId}::uuid AND id=${auctioneerId}::uuid`,
    };
    for (const [label, finish] of Object.entries(end)) {
      const id = await auctioneer(admin, org);
      const sent = await dispatch(admin, org, id, "SENT");
      const key = await issue(access, org, id);
      const use = { keyId: key, ipHash: IP_HASH };
      assert.equal(await portal.recordDownload(org.tenantId, use, sent.id), true, `${label}: antes`);
      await finish(id, key);
      assert.equal((await portal.findKey(org.tenantId, key))!.live, false, label);
      assert.deepEqual(await portal.listDispatches(org.tenantId, key), [], label);
      assert.equal(await portal.findPackage(org.tenantId, key, sent.id), undefined, label);
      assert.equal(await portal.recordDownload(org.tenantId, use, sent.id), false, label);
      assert.equal(await portal.confirm(org.tenantId, use, sent.id, "192.0.2.0/24"), false, label);
      assert.equal((await dispatchRow(admin, org, sent.id)).status, "SENT", label);
    }
    const inactive = await auctioneer(admin, org, "INACTIVE");
    assert.equal(await access.issue({ tenantId: org.tenantId, userId: org.userId, auctioneerId: inactive, secretHash: HASH, validDays: 30 }), "inactive");
  });
});

test("confirmações simultâneas valem uma vez; a data não muda e cada uso fica na trilha", async () => {
  await withFixture(async ({ admin, org, portal, access }) => {
    const id = await auctioneer(admin, org);
    const sent = await dispatch(admin, org, id, "SENT");
    const key = await issue(access, org, id);
    const use = { keyId: key, ipHash: IP_HASH };
    await portal.recordEntry(org.tenantId, use, "DENIED");
    await portal.recordEntry(org.tenantId, use, "ALLOWED");
    assert.equal(await portal.recordDownload(org.tenantId, use, sent.id), true);

    const repository = new PrismaAuctionLotDispatchRepository(admin);
    const [listed] = await repository.listDispatches(org.tenantId, sent.eventId, scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]));
    const [downloaded] = await admin.$queryRaw<Array<{ occurred_at: Date }>>`
      SELECT occurred_at FROM auctioneer_portal_accesses
       WHERE tenant_id=${org.tenantId}::uuid AND dispatch_id=${sent.id}::uuid AND action='DOWNLOAD'
    `;
    assert.equal(listed!.downloadedAt?.getTime(), downloaded!.occurred_at.getTime(), "a baixa do portal aparece no envio");

    assert.deepEqual(await Promise.all([1, 2].map(() => portal.confirm(org.tenantId, use, sent.id, "192.0.2.0/24"))), [true, true]);
    const first = await dispatchRow(admin, org, sent.id);
    assert.equal(first.status, "CONFIRMED");
    assert.equal(first.confirmed_ip_prefix, "192.0.2.0/24");
    assert.equal(await portal.confirm(org.tenantId, use, sent.id, "198.51.100.0/24"), true);
    assert.deepEqual(await dispatchRow(admin, org, sent.id), first);

    assert.deepEqual(await accessRows(admin, org), [
      "CONFIRM ALLOWED", "CONFIRM ALLOWED", "CONFIRM ALLOWED", "DOWNLOAD ALLOWED", "ENTER ALLOWED", "ENTER DENIED",
    ]);
    assert.equal((await access.read(org.tenantId, id))!.accesses.length, 6);
  });
});

async function withFixture(callback: (fixture: Fixture) => Promise<void>): Promise<void> {
  const admin = createPrismaClient(connectionString!);
  // O portal roda com papel sem privilégio de contornar o isolamento do banco.
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    for (const prefix of ["portal-a", "portal-b"]) {
      const suffix = randomUUID().slice(0, 8);
      orgs.push(await createOrgWithUser(admin, {
        name: `Org ${prefix} ${suffix}`, slug: `${prefix}-${suffix}`,
        email: `${prefix}-${suffix}@test.invalid`, password: "P@ssw0rd-portal",
      }));
    }
    await callback({
      admin, org: orgs[0]!, other: orgs[1]!,
      portal: new PrismaAuctioneerPortalRepository(role.client),
      access: new PrismaAuctioneerPortalAccessRepository(role.client),
    });
  } finally {
    await role.drop();
    for (const { tenantId } of orgs) {
      await admin.$executeRaw`DELETE FROM auctioneer_portal_accesses WHERE tenant_id=${tenantId}::uuid`;
      await admin.$executeRaw`DELETE FROM auctioneer_portal_keys WHERE tenant_id=${tenantId}::uuid`;
      await admin.$executeRaw`DELETE FROM auction_lot_dispatches WHERE tenant_id=${tenantId}::uuid`;
      await admin.$executeRaw`DELETE FROM official_auctioneers WHERE tenant_id=${tenantId}::uuid`;
      await admin.$executeRaw`DELETE FROM auction_events WHERE tenant_id=${tenantId}::uuid`;
    }
    await cleanupIdentityFixture(admin, orgs.map(({ tenantId }) => tenantId));
    await admin.$disconnect();
  }
}

async function issue(access: PrismaAuctioneerPortalAccessRepository, org: OrgFixture, auctioneerId: string, secretHash = HASH): Promise<string> {
  const issued = await access.issue({ tenantId: org.tenantId, userId: org.userId, auctioneerId, secretHash, validDays: 30 });
  assert.ok(typeof issued === "object", `emissão recusada: ${String(issued)}`);
  return issued.key.id;
}

async function auctioneer(admin: PrismaClient, org: OrgFixture, status = "ACTIVE"): Promise<string> {
  const [row] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO official_auctioneers (tenant_id,name,email,status,created_by,updated_by)
    VALUES (${org.tenantId}::uuid,'Leiloeiro','leiloeiro@test.invalid',${status},${org.userId}::uuid,${org.userId}::uuid)
    RETURNING id::text
  `;
  return row!.id;
}

/** Cada envio tem o seu leilão: o banco aceita um envio vivo por leilão. */
async function dispatch(admin: PrismaClient, org: OrgFixture, auctioneerId: string, status: string, cancelled = false) {
  const [event] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO auction_events (tenant_id,name,auction_on,status,version,client_action_id,created_by,updated_by)
    VALUES (${org.tenantId}::uuid,'Leilão',now()+interval '1 day','DRAFT',1,gen_random_uuid(),${org.userId}::uuid,${org.userId}::uuid)
    RETURNING id::text
  `;
  if (cancelled) {
    await admin.$executeRaw`UPDATE auction_events SET cancelled_at=now() WHERE tenant_id=${org.tenantId}::uuid AND id=${event!.id}::uuid`;
  }
  const [row] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO auction_lot_dispatches (tenant_id,event_id,auctioneer_id,recipient_email,status,artifact_ref,created_by,updated_by)
    VALUES (${org.tenantId}::uuid,${event!.id}::uuid,${auctioneerId}::uuid,'leiloeiro@test.invalid',${status},'artifact.zip',${org.userId}::uuid,${org.userId}::uuid)
    RETURNING id::text
  `;
  return { id: row!.id, eventId: event!.id };
}

async function dispatchRow(admin: PrismaClient, org: OrgFixture, id: string) {
  const [row] = await admin.$queryRaw<Array<{ status: string; confirmed_at: string | null; confirmed_ip_prefix: string | null }>>`
    SELECT status, confirmed_at::text, confirmed_ip_prefix FROM auction_lot_dispatches
     WHERE tenant_id=${org.tenantId}::uuid AND id=${id}::uuid
  `;
  return row!;
}

async function accessRows(admin: PrismaClient, org: OrgFixture): Promise<string[]> {
  const rows = await admin.$queryRaw<Array<{ entry: string }>>`
    SELECT action || ' ' || outcome AS entry FROM auctioneer_portal_accesses
     WHERE tenant_id=${org.tenantId}::uuid ORDER BY entry
  `;
  return rows.map(({ entry }) => entry);
}
