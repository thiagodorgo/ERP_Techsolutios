import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { JobEnvelope, JobPayload } from "../src/infra/jobs/job.types.js";
import type { AuctionLotArtifactStore } from "../src/modules/auction/auction-lot-artifact-store.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import type { AuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import { createAuctioneerLinkRouter, PrismaAuctionLotPublicRepository } from "../src/modules/auction/auction-lot-public.routes.js";
import { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { createPortalApp } from "../src/portal-app.js";
import { cleanupIdentityFixture, closeServer, createOrgWithUser, getBaseUrl } from "./helpers/auth-identity-fixture.js";

test("B-LEG-M06-09 F7: o ZIP baixado pertence ao despacho e à tentativa confirmados", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "leilao-pacote-confirmado-db requer DATABASE_URL");
  const db = createPrismaClient(connectionString);
  let tenantIdToClean: string | undefined;
  t.after(async () => {
    try {
      if (tenantIdToClean) await cleanupFixture(db, tenantIdToClean);
    } finally {
      await db.$disconnect();
    }
  });
  const fixtureId = randomUUID();
  const actor = await createOrgWithUser(db, {
    name: "Organização fictícia do pacote",
    slug: `pacote-${fixtureId}`,
    email: `pacote-${fixtureId}@test.invalid`,
    password: `Fixture!${fixtureId}`,
  });
  const { tenantId, userId } = actor;
  tenantIdToClean = tenantId;
  const ownership = { tenant_id: tenantId, created_by: userId, updated_by: userId };
  await db.userAccessScope.create({ data: { ...ownership, user_id: userId, scope_type: "ORGANIZATION" } });
  const profile = await db.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Perfil do pacote", scope: "PUBLIC_AGREEMENT" },
  });
  const yard = await db.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(db, tenantId), name: "Pátio fictício", address: "Rua de teste" } });
  const auctioneer = await db.officialAuctioneer.create({
    data: { ...ownership, name: "Leiloeiro fictício", email: "leiloeiro@test.invalid" },
  });

  const artifacts = new Map<string, Buffer>();
  const artifactBytes = (ref: string) => {
    const bytes = artifacts.get(ref);
    assert.ok(bytes, "o preparador deve ter gravado o artefato solicitado");
    return bytes;
  };
  const store: AuctionLotArtifactStore = {
    retention: "permanent",
    async put({ dispatchId, version, filePath }) {
      const ref = `${dispatchId}/v${version}.zip`;
      artifacts.set(ref, await readFile(filePath));
      return { ref };
    },
    async head({ ref }) { return { bytes: artifactBytes(ref).length }; },
    async open({ ref }) { return Readable.from([artifactBytes(ref)]); },
    async assertPermanentRetention() {},
  };
  const deliveries: { download: string; confirm: string }[] = [];
  const mailer: AuctionLotMailer = {
    async send(message) {
      const download = mailLink(message.text, "Download");
      const confirm = mailLink(message.text, "Confirmação");
      deliveries.push({ download, confirm });
      return { messageId: `teste-${deliveries.length}` };
    },
  };
  const repository = new PrismaAuctionLotDispatchRepository(db);
  const service = new AuctionLotDispatchService(repository, new RlsUserAccessScopeRepository(db), {
    providerAvailable: true,
    senderDomain: "test.invalid",
  });
  const prepare = createAuctionLotDispatchPrepareJobHandler({ client: db, store });
  const send = createAuctionLotDispatchSendJobHandler({ client: db, mailer, store });

  const readDispatch = (dispatchId: string) => withTenantRls(db, tenantId, (tx) =>
    tx.auctionLotDispatch.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: tenantId, id: dispatchId } },
    }),
  );
  const prepareAndSend = async (name: string, lotNumber: string) => {
    const event = await db.auctionEvent.create({
      data: { ...ownership, name, auction_on: new Date(Date.now() + 86_400_000), client_action_id: randomUUID() },
    });
    const [process] = await db.$queryRaw<[{ id: string }]>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified,
         unidentified_reason, status, entered_at, custody_seq_head)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade fictícia',
              true, 'Em identificação', 'ACTIVE_CUSTODY', now(), 0)
      RETURNING id::text
    `;
    await db.auctionLot.create({
      data: { ...ownership, event_id: event.id, process_id: process.id, lot_number: lotNumber },
    });

    const dispatch = await service.create(actor, event.id, { auctioneer_id: auctioneer.id });
    const prepareJob = job(tenantId, "auction.lot-dispatch.prepare", { dispatch_id: dispatch.id });
    await prepare(prepareJob.payload, prepareJob);
    const ready = await readDispatch(dispatch.id);
    assert.equal(ready.status, "READY");
    assert.ok(ready.artifact_ref);
    assert.equal(ready.confirmed_at, null);

    const { attemptId } = await service.send(actor, event.id, dispatch.id);
    const sendJob = job(tenantId, "auction.lot-dispatch.send", { attempt_id: attemptId });
    await send(sendJob.payload, sendJob);
    const sent = await readDispatch(dispatch.id);
    assert.equal(sent.status, "SENT");
    assert.equal(sent.artifact_ref, ready.artifact_ref);
    assert.equal(sent.confirmed_at, null);
    return { dispatchId: dispatch.id, attemptId, ref: ready.artifact_ref };
  };

  const control = await prepareAndSend("Certame de controle", "001");
  const target = await prepareAndSend("Certame do pacote", "002");
  assert.equal(deliveries.length, 2);
  const delivered = deliveries[1]!;
  assert.notEqual(target.ref, control.ref);

  const app = createPortalApp({ auctioneerRouter: createAuctioneerLinkRouter(new PrismaAuctionLotPublicRepository(db), store) });
  const server = app.listen(0, "127.0.0.1");
  try {
    const baseUrl = await getBaseUrl(server);
    const download = await fetch(`${baseUrl}${delivered.download}/download`, { method: "POST" });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "application/zip");
    const zip = Buffer.from(await download.arrayBuffer());
    assert.ok(zip.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), "o download deve ser um ZIP");
    assert.ok(zip.equals(artifactBytes(target.ref)), "o download deve servir os bytes do pacote alvo");
    assert.equal(zip.equals(artifactBytes(control.ref)), false);

    const confirm = await fetch(`${baseUrl}${delivered.confirm}/confirm`, { method: "POST" });
    assert.equal(confirm.status, 200);
    assert.deepEqual(await confirm.json(), { status: "confirmed" });

    const confirmed = await readDispatch(target.dispatchId);
    assert.equal(confirmed.status, "CONFIRMED", "a confirmação deve pertencer ao despacho do ZIP baixado");
    assert.ok(confirmed.confirmed_at);
    assert.equal(confirmed.artifact_ref, target.ref);
    assert.equal(confirmed.artifact_bytes, BigInt(zip.length));
    assert.equal(confirmed.artifact_sha256, createHash("sha256").update(zip).digest("hex"));

    const attempt = await withTenantRls(db, tenantId, (tx) =>
      tx.auctionLotDispatchAttempt.findUniqueOrThrow({
        where: { tenant_id_id: { tenant_id: tenantId, id: target.attemptId } },
        include: { tokens: { orderBy: { kind: "desc" } } },
      }),
    );
    assert.equal(attempt.dispatch_id, confirmed.id);
    assert.equal(attempt.status, "SENT");
    assert.equal(attempt.message_id, "teste-2");
    assert.deepEqual(attempt.tokens.map((token) => ({
      dispatchId: token.dispatch_id,
      kind: token.kind,
      downloads: token.download_count,
      downloaded: token.downloaded_at !== null,
      used: token.used_at !== null,
    })), [
      { dispatchId: confirmed.id, kind: "DOWNLOAD", downloads: 1, downloaded: true, used: false },
      { dispatchId: confirmed.id, kind: "CONFIRM", downloads: 0, downloaded: false, used: true },
    ]);

    const untouched = await readDispatch(control.dispatchId);
    assert.equal(untouched.status, "SENT");
    assert.equal(untouched.confirmed_at, null);
  } finally {
    await closeServer(server);
  }
});

function mailLink(text: string, label: "Download" | "Confirmação"): string {
  const link = text.split("\n").find((line) => line.startsWith(`${label}: `))?.slice(label.length + 2);
  assert.ok(link, `o mailer deve receber o link de ${label}`);
  const { pathname } = new URL(link, "http://127.0.0.1");
  assert.ok(/^\/portal\/v1\/auctioneer\/links\/[^/]+$/.test(pathname), "o envelope deve apontar para a porta do leiloeiro");
  return pathname;
}

function job(tenantId: string, name: JobEnvelope["name"], payload: JobPayload): JobEnvelope {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), name, payload, tenantId, correlationId: randomUUID(),
    status: "processing", attempts: 0, maxAttempts: 3, backoffMs: 1000,
    runAfter: now, createdAt: now, updatedAt: now,
  };
}

async function cleanupFixture(db: PrismaClient, tenantId: string): Promise<void> {
  const where = { tenant_id: tenantId };
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.auctionLotDispatchOutbox.deleteMany({ where });
    await tx.auctionLotDispatchToken.deleteMany({ where });
    await tx.auctionLotDispatchAttempt.deleteMany({ where });
    await tx.auctionLotDispatchItem.deleteMany({ where });
    await tx.auctionLotDispatch.deleteMany({ where });
    await tx.auctionLot.deleteMany({ where });
    await tx.auctionEvent.deleteMany({ where });
    await tx.officialAuctioneer.deleteMany({ where });
    await tx.impoundProcess.deleteMany({ where });
    await tx.yard.deleteMany({ where });
    await tx.branch.deleteMany({ where });
    await tx.jurisdictionProfile.deleteMany({ where });
  });
  await cleanupIdentityFixture(db, [tenantId]);
}
