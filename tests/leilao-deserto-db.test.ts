import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { databaseErrorCodes } from "../src/database/transient-db-error.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("leilao-deserto-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { app } = await import("../src/app.js");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
  const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const client = createPrismaClient(connectionString);

  async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
    const server: Server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  }

  test("LD1-db · a rota de leilão sem lance alcança o serviço Prisma e preserva 404 tenant-scoped", async () => {
    const tenantId = randomUUID();
    const processId = randomUUID();
    await withApp(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/auction/deserted`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "manager" },
        body: JSON.stringify({ round_number: 1, custody_seq: 0 }),
      });
      const body = (await response.json()) as { error?: { reason?: string } };
      assert.deepEqual({ http: response.status, reason: body.error?.reason }, { http: 404, reason: "process_not_found" });
    });
  });

  test("T-10-db · migração fecha apenas lote de deserto comprovado depois da inclusão", async () => {
    const migration = readFileSync(new URL("../prisma/migrations/20270117050500_auction_lot_close_reason/migration.sql", import.meta.url), "utf8");
    const statements = migration.split("\n").filter((line) => !line.startsWith("--")).join("\n")
      .split(";").map((statement) => statement.trim()).filter((statement) => statement && statement !== "BEGIN" && statement !== "COMMIT");
    const rollback = new Error("descartar o ambiente temporário da migração");
    await assert.rejects(client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`;
      await tx.$executeRaw`CREATE TEMP TABLE auction_lots (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL, process_id uuid NOT NULL, event_id uuid NOT NULL,
        status text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
        withdrawn_at timestamptz, sample text NOT NULL
      )`;
      await tx.$executeRaw`CREATE TEMP TABLE impound_processes (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, status text NOT NULL)`;
      await tx.$executeRaw`CREATE TEMP TABLE auction_edicts (tenant_id uuid NOT NULL, process_id uuid NOT NULL, event_id uuid, round_number integer NOT NULL)`;
      await tx.$executeRaw`CREATE TEMP TABLE auction_attempts (tenant_id uuid NOT NULL, process_id uuid NOT NULL, round_number integer NOT NULL, id uuid PRIMARY KEY, outcome text NOT NULL)`;
      await tx.$executeRaw`CREATE TEMP TABLE custody_events (tenant_id uuid NOT NULL, process_id uuid NOT NULL, type text NOT NULL, payload jsonb NOT NULL, occurred_at timestamptz NOT NULL)`;
      const firstTenant = randomUUID();
      const secondTenant = randomUUID();
      const closedAt = new Date("2026-01-10T00:00:00.000Z");
      const oldDate = new Date("2026-01-01T00:00:00.000Z");
      const newDate = new Date("2026-01-12T00:00:00.000Z");
      for (const sample of ["deserto", "novo lote", "outro evento", "retirado", "vendido"]) {
        const tenantId = sample === "vendido" ? secondTenant : firstTenant;
        const processId = randomUUID();
        const eventId = randomUUID();
        const edictEventId = sample === "outro evento" ? randomUUID() : eventId;
        const attemptId = randomUUID();
        const createdAt = sample === "novo lote" ? newDate : oldDate;
        const withdrawnAt = sample === "retirado" ? closedAt : null;
        await tx.$executeRaw`INSERT INTO auction_lots VALUES
          (${randomUUID()}::uuid, ${tenantId}::uuid, ${processId}::uuid, ${eventId}::uuid, 'PLANNED', ${createdAt}, ${createdAt}, ${withdrawnAt}::timestamptz, ${sample})`;
        await tx.$executeRaw`INSERT INTO impound_processes VALUES (${processId}::uuid, ${tenantId}::uuid, 'ACTIVE_CUSTODY')`;
        await tx.$executeRaw`INSERT INTO auction_edicts VALUES (${tenantId}::uuid, ${processId}::uuid, ${edictEventId}::uuid, 1)`;
        await tx.$executeRaw`INSERT INTO auction_attempts VALUES (${tenantId}::uuid, ${processId}::uuid, 1, ${attemptId}::uuid, 'DESERTED')`;
        await tx.$executeRaw`INSERT INTO custody_events VALUES
          (${tenantId}::uuid, ${processId}::uuid, 'AUCTION_CLOSED', jsonb_build_object('attemptId', ${attemptId}::text, 'outcome', 'DESERTED'), ${closedAt})`;
        if (sample === "vendido") {
          await tx.$executeRaw`INSERT INTO auction_edicts VALUES (${tenantId}::uuid, ${processId}::uuid, ${eventId}::uuid, 2)`;
          await tx.$executeRaw`INSERT INTO auction_attempts VALUES (${tenantId}::uuid, ${processId}::uuid, 2, ${randomUUID()}::uuid, 'SOLD')`;
        }
      }
      const plan = [
        { sample: "deserto", status: "CANCELLED", close_reason: "DESERTED", closed_at: closedAt },
        ...["novo lote", "outro evento", "retirado", "vendido"].map((sample) => ({
          sample, status: "PLANNED", close_reason: null, closed_at: null,
        })),
      ];
      const apply = async () => {
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        const rows = await tx.$queryRaw`SELECT sample, status, close_reason, closed_at FROM auction_lots ORDER BY sample COLLATE "C"`;
        assert.deepEqual(rows, plan);
      };
      await tx.$executeRaw`SAVEPOINT before_lot_migration`;
      await apply();
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_lot_migration`;
      const changed = await tx.$queryRaw`SELECT count(*)::int AS closed FROM auction_lots WHERE status = 'CANCELLED'`;
      assert.deepEqual(changed, [{ closed: 0 }]);
      await apply();
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  });

  test("LD1/LD5/LD6-db · atômico Prisma fecha período, encadeia eventos e aplica guardas sob a trava", async (t) => {
    const suffix = randomUUID().slice(0, 8);
    const tenant = await client.tenant.create({ data: { name: `Organização teste ${suffix}`, slug: `org-teste-${suffix}` } });
    try {
      const seeded = await withTenantRls(client, tenant.id, async (tx) => {
        const service = await tx.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Diária teste" } });
        const table = await tx.priceTable.create({ data: { tenant_id: tenant.id, name: "Tabela teste", currency: "BRL", status: "published", is_active: true } });
        await tx.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
        const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil teste", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id } });
        const process = await tx.impoundProcess.create({ data: { tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Em identificação", status: "LOTTED", entered_at: new Date("2026-01-01T00:00:00.000Z"), custody_seq_head: 0, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: service.id, regime_release_requirements: [] } });
        const occurredAt = new Date("2026-01-01T00:00:00.000Z");
        const payload = { from: null, to: "IN_REMOVAL" };
        const prevHash = genesisHash(tenant.id, process.id);
        const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt, actorId: null });
        await tx.custodyEvent.create({ data: { tenant_id: tenant.id, process_id: process.id, seq: 1, type: "STATUS_CHANGE", payload, occurred_at: occurredAt, prev_hash: prevHash, hash } });
        await tx.impoundProcess.update({ where: { id: process.id }, data: { custody_seq_head: 1, custody_hash_head: hash } });
        const actorId = randomUUID();
        const eventData = {
          tenant_id: tenant.id, name: "Leilão de teste", auction_on: new Date("2026-01-10"),
          classification: "CONSERVED", created_by: actorId, updated_by: actorId,
        };
        const event = await tx.auctionEvent.create({ data: { ...eventData, client_action_id: randomUUID() } });
        const nextEvent = await tx.auctionEvent.create({ data: { ...eventData, client_action_id: randomUUID() } });
        const lot = await tx.auctionLot.create({ data: {
          tenant_id: tenant.id, event_id: event.id, process_id: process.id, lot_number: "001",
          classification: "CONSERVED", created_at: occurredAt, created_by: actorId, updated_by: actorId,
        } });
        await tx.auctionEdict.create({ data: { tenant_id: tenant.id, process_id: process.id, event_id: event.id, round_number: 1, classification: "CONSERVED", appraisal_amount: "10000.00", min_bid_amount: "5000.00", edict_reference: "EDITAL-1", published_at: occurredAt, business_days: 15, status: "LOTTED" } });
        await tx.impoundDailySuspension.create({ data: { tenant_id: tenant.id, process_id: process.id, started_at: occurredAt, reason: "AUCTION" } });
        return { processId: process.id, lotId: lot.id, nextEventId: nextEvent.id, actorId };
      });
      const repo = new RlsPrismaAuctionRepository(client);
      await assert.rejects(
        () => repo.desertAfterLotAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "LOTTED", roundNumber: 1, expectedCustodySeq: 0, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "auction_reading_stale",
      );
      await assert.rejects(
        () => repo.desertAfterLotAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "LOTTED", roundNumber: 2, expectedCustodySeq: 1, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "deserted_round_not_lotted",
      );
      await withTenantRls(client, tenant.id, (tx) => tx.auctionAttempt.create({ data: { tenant_id: tenant.id, process_id: seeded.processId, round_number: 1, outcome: "SOLD", winner_ref: "REF-CONTROLE", sold_amount: "8000.00", sale_note_reference: "NOTA-CONTROLE" } }));
      await assert.rejects(
        () => repo.desertAfterLotAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "LOTTED", roundNumber: 1, expectedCustodySeq: 1, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "deserted_round_has_result",
      );
      await withTenantRls(client, tenant.id, (tx) => tx.auctionAttempt.deleteMany({ where: { tenant_id: tenant.id, process_id: seeded.processId, round_number: 1 } }));
      const actAt = new Date("2026-01-10T00:00:00.000Z");
      const snapshot = await repo.desertAfterLotAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "LOTTED", roundNumber: 1, expectedCustodySeq: 1, notes: "Sem lance", occurredAt: actAt });
      const sweepAtAct = await (await createDefaultChargeService()).accrueProcess(tenant.id, seeded.processId, actAt);
      const measured = await withTenantRls(client, tenant.id, async (tx) => ({
        process: await tx.impoundProcess.findUnique({ where: { id: seeded.processId } }),
        openPeriods: await tx.impoundDailySuspension.count({ where: { tenant_id: tenant.id, process_id: seeded.processId, ended_at: null } }),
        suspension: await tx.impoundDailySuspension.findFirst({ where: { tenant_id: tenant.id, process_id: seeded.processId } }),
        events: await tx.custodyEvent.findMany({ where: { tenant_id: tenant.id, process_id: seeded.processId }, orderBy: { seq: "asc" } }),
        lot: await tx.auctionLot.findUnique({ where: { id: seeded.lotId } }),
      }));
      assert.deepEqual(
        { status: snapshot.status, outcome: snapshot.attempts.at(-1)?.outcome, openPeriods: measured.openPeriods, endedAtMs: measured.suspension?.ended_at?.getTime(), sweepAtAct: sweepAtAct.accrued, seq: measured.process?.custody_seq_head, reasons: measured.events.slice(-2).map((event) => (event.payload as { reason?: string }).reason ?? event.type) },
        { status: "ACTIVE_CUSTODY", outcome: "DESERTED", openPeriods: 0, endedAtMs: actAt.getTime(), sweepAtAct: 0, seq: 3, reasons: ["AUCTION_CLOSED", "deserted_after_lot"] },
      );
      assert.equal(measured.lot?.status, "CANCELLED");
      assert.equal(measured.lot.close_reason, "DESERTED");
      assert.equal(measured.lot.closed_at?.getTime(), actAt.getTime());
      const secondLot = await withTenantRls(client, tenant.id, (tx) => tx.auctionLot.create({
        data: {
          tenant_id: tenant.id, event_id: seeded.nextEventId, process_id: seeded.processId,
          lot_number: "001", classification: "CONSERVED", created_by: seeded.actorId, updated_by: seeded.actorId,
        },
      }));
      assert.equal(secondLot.status, "PLANNED");
      await assert.rejects(
        () => withTenantRls(client, tenant.id, (tx) => tx.$executeRaw`
          UPDATE auction_lots
          SET close_reason = 'DESERTED', closed_at = ${actAt}
          WHERE tenant_id = ${tenant.id}::uuid AND id = ${secondLot.id}::uuid
        `),
        (error: unknown) => databaseErrorCodes(error).includes("23514")
          && String(error).includes("auction_lots_close_reason_chk"),
      );
      await assert.rejects(
        () => repo.desertAfterLotAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "LOTTED", roundNumber: 1, expectedCustodySeq: 1, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "concurrent_custody_append",
      );
      await withTenantRls(client, tenant.id, async (tx) => {
        await tx.impoundProcess.update({ where: { id: seeded.processId }, data: { status: "AUCTION_ELIGIBLE" } });
        for (const round of [2, 3, 4]) await tx.auctionEdict.create({ data: { tenant_id: tenant.id, process_id: seeded.processId, round_number: round, classification: "CONSERVED", appraisal_amount: "10000.00", min_bid_amount: "5000.00", edict_reference: `EDITAL-${round}`, published_at: new Date("2026-01-01T00:00:00.000Z"), business_days: 15, status: "DESIGNATED" } });
        await tx.auctionAttempt.create({ data: { tenant_id: tenant.id, process_id: seeded.processId, round_number: 3, outcome: "DESERTED" } });
      });
      await assert.rejects(
        () => repo.prepareAuctionAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "AUCTION_ELIGIBLE", roundNumber: 2, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "prep_round_has_result",
      );
      await repo.prepareAuctionAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "AUCTION_ELIGIBLE", roundNumber: 4, occurredAt: new Date() });
      await assert.rejects(
        () => repo.lotAuctionAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "AUCTION_PREP", roundNumber: 2, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "lot_round_has_result",
      );
      await withTenantRls(client, tenant.id, (tx) => tx.impoundProcess.update({ where: { id: seeded.processId }, data: { status: "AUCTION_ELIGIBLE" } }));
      await assert.rejects(
        () => repo.recordAttemptAtomic({ tenantId: tenant.id, processId: seeded.processId, expectedFrom: "AUCTION_ELIGIBLE", roundNumber: 2, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "attempt_round_not_new",
      );
      await withTenantRls(client, tenant.id, async (tx) => {
        await tx.impoundProcess.update({ where: { id: seeded.processId }, data: { status: "AUCTIONED" } });
        await tx.auctionAttempt.create({ data: { tenant_id: tenant.id, process_id: seeded.processId, round_number: 4, outcome: "SOLD", winner_ref: "REF-NEUTRA", sold_amount: "8000.00", sale_note_reference: "NOTA-4" } });
      });
      await assert.rejects(
        async () => repo.defaultAuctionAtomic({ expectedCustodySeq: (await repo.getState(tenant.id, seeded.processId))?.custodySeqHead ?? -1, tenantId: tenant.id, processId: seeded.processId, expectedFrom: "AUCTIONED", roundNumber: 2, occurredAt: new Date() }),
        (error: unknown) => (error as { reason?: string }).reason === "default_round_not_new",
      );

      await t.test("J1-EDITAL-SEM-EVENTO-db · deserto preserva o lote de outro evento", async () => {
        const unlinked = await withTenantRls(client, tenant.id, async (tx) => {
          await tx.auctionEdict.updateMany({
            where: { tenant_id: tenant.id, process_id: seeded.processId, round_number: 2 },
            data: { status: "LOTTED", event_id: null },
          });
          return tx.impoundProcess.update({ where: { id: seeded.processId }, data: { status: "LOTTED" } });
        });
        const unlinkedResult = await repo.desertAfterLotAtomic({
          tenantId: tenant.id, processId: seeded.processId, expectedFrom: "LOTTED", roundNumber: 2,
          expectedCustodySeq: unlinked.custody_seq_head, occurredAt: new Date(secondLot.created_at.getTime() + 1),
        });
        assert.equal(unlinkedResult.attempts.find((attempt) => attempt.roundNumber === 2)?.outcome, "DESERTED");
        const preserved = await withTenantRls(client, tenant.id, (tx) => tx.auctionLot.findUniqueOrThrow({ where: { id: secondLot.id } }));
        assert.deepEqual(
          { status: preserved.status, reason: preserved.close_reason, closedAt: preserved.closed_at },
          { status: "PLANNED", reason: null, closedAt: null },
        );
      });
    } finally {
      const tables = await client.$queryRaw<Array<{ table_name: string }>>`SELECT DISTINCT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid' AND table_name <> 'tenants'`;
      await client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const { table_name: table } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenant.id);
      });
      await client.tenant.deleteMany({ where: { id: tenant.id } });
    }
  });
}
