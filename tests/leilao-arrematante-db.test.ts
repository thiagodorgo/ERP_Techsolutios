import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuctionWinnerRepository } from "../src/modules/auction/auction-winner.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
test("arrematante: repositorio respeita permissao e organizacao", async (t) => {
  assert.ok(url, "DATABASE_URL obrigatória");
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  t.after(async () => {
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  });
  role = await createEphemeralRole(admin, url);
  const { client } = role;
  const [posture] = await client.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  const suffix = randomUUID();
  const a = await client.tenant.create({ data: { name: "Teste A", slug: `winner-a-${suffix}` } });
  const b = await client.tenant.create({ data: { name: "Teste B", slug: `winner-b-${suffix}` } });
  const repo = new PrismaAuctionWinnerRepository();
  const sale = await withTenantRls(client, a.id, async (tx) => {
    const service = await tx.serviceCatalog.create({ data: { tenant_id: a.id, name: "Diaria" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: a.id, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id } });
    const process = await tx.impoundProcess.create({ data: { tenant_id: a.id, profile_id: profile.id, origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Teste", status: "LOTTED", entered_at: new Date(), custody_seq_head: 0, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: service.id, regime_release_requirements: [] } });
    return tx.auctionAttempt.create({ data: { tenant_id: a.id, process_id: process.id, round_number: 1, outcome: "SOLD" } });
  });
  const input = { tenantId: a.id, saleId: sale.id, name: "Pessoa Sintetica", documentType: "CPF", documentNumber: "12345678901", recordedBy: randomUUID() };
  await withTenantRls(client, a.id, async (tx) => { await repo.save(tx, input); await repo.save(tx, input); assert.equal((await repo.findForSale(a.id, sale.id, true, tx))?.name, input.name); assert.equal(await repo.findForSale(a.id, sale.id, false, tx), undefined); });
  await withTenantRls(client, b.id, async (tx) => { assert.equal(await repo.findForSale(b.id, sale.id, true, tx), undefined); assert.equal(await repo.findForSale(a.id, sale.id, true, tx), undefined); });
  await assert.rejects(() => withTenantRls(client, b.id, (tx) => repo.save(tx, input)), /auction_winner_save_failed/);
  await assert.rejects(() => withTenantRls(client, b.id, (tx) => repo.save(tx, { ...input, tenantId: b.id })), /auction_winner_save_failed/);
  await assert.rejects(() => withTenantRls(client, a.id, (tx) => repo.save(tx, { ...input, name: "Outra Pessoa" })), { statusCode: 409, reason: "auction_winner_conflict" });
});

test("arrematante: guardado e nao vaza", async (t) => {
  assert.ok(url, "DATABASE_URL obrigatória");
  const { env } = await import("../src/config/env.js");
  const originalPersistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  t.after(() => { env.CORE_SAAS_PERSISTENCE = originalPersistence; });
  const client = createPrismaClient(url);
  const { default: express } = await import("express");
  const { once } = await import("node:events");
  const { AuctionService } = await import("../src/modules/auction/auction.service.js");
  const { AuctionError } = await import("../src/modules/auction/auction.types.js");
  const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
  const { createHttpLogger } = await import("../src/infra/logging/logger.js");
  const { createLockedChargeReader } = await import("../src/modules/charging/charge-locked-reader.js");
  const { prisma } = await import("../src/database/prisma.js");
  const userId = randomUUID();
  const name = 'T-E16-NOME-UM, T-E16-NOME-DOIS; "T-E16-NOME-TRES"\r\nT-E16-NOME-QUATRO';
  const document = "T-E16-DOC-UM, T-E16-DOC-DOIS";
  const identity = { winner_name: name, winner_document_type: "OUTRO", winner_document_number: document };
  const auctionDay = "2026-06-01";
  const saleBody = { auction_on: auctionDay, round_number: 1, sold_amount: "100.00", winner_ref: "REF-***", sale_note_reference: "NOTA-01", ...identity };
  const logs: string[] = [];
  const repository = new RlsPrismaAuctionRepository(client);
  const service = Object.assign(Object.create(AuctionService.prototype) as AuctionService, {
    repository,
    assertAuctionProcessScope: ({ tenantId }: { tenantId: string }, id: string) =>
      withTenantRls(client, tenantId, (tx) => tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, id } })),
    custodyDocumentationGap: async () => undefined,
    closeDailies: async () => ({ errors: 0 }),
    chargeState: (tenantId: string, id: string, now: Date) =>
      withTenantRls(client, tenantId, (tx) => createLockedChargeReader(tx).getReleaseChargeState(tenantId, id, now)),
  });
  const app = express();
  app.use(createHttpLogger({}, { level: "info", destination: { write: (line: string) => { logs.push(line); } } }));
  app.use(express.json());
  app.use(createAuctionRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");

  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const tenant = await client.tenant.create({ data: { name: "Teste de retorno", slug: `winner-import-${randomUUID()}` } });
    const { id: tenantId } = tenant;
    const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(client, tenantId, work);
    const fixtures = await inTenant(async (tx) => {
      await tx.user.create({ data: { id: userId, tenant_id: tenantId, name: "Operador", email: `${userId}@example.invalid` } });
      const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: catalog.id } });
      const event = await tx.auctionEvent.create({ data: { tenant_id: tenantId, name: "Leilão sintético", auction_on: new Date(auctionDay), client_action_id: randomUUID(), created_by: userId, updated_by: userId } });
      const lotted = async () => {
        const process = await tx.impoundProcess.create({
          data: {
            tenant_id: tenantId, profile_id: profile.id, origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Teste",
            status: "LOTTED", entered_at: new Date(`${auctionDay}T12:00:00Z`), custody_seq_head: 0, regime_scope: "PUBLIC_AGREEMENT",
            regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
            regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: catalog.id, regime_release_requirements: [],
          },
        });
        await tx.auctionEdict.create({ data: { tenant_id: tenantId, process_id: process.id, round_number: 1, classification: "CONSERVED", status: "LOTTED", edict_reference: "EDITAL-01", min_bid_amount: "50.00", published_at: new Date(), business_days: 15 } });
        await tx.auctionLot.create({ data: { tenant_id: tenantId, event_id: event.id, process_id: process.id, created_by: userId, updated_by: userId } });
        return process.id;
      };
      return { eventId: event.id, importedId: await lotted(), rejectedId: await lotted() };
    });
    const post = async (path: string, body: unknown) => {
      const result = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" },
        body: JSON.stringify(body),
      });
      return { status: result.status, body: await result.text() };
    };
    const csvRow = { outcome: "SOLD", process_id: fixtures.importedId, ...saleBody };
    const csvCells = Object.values(csvRow).map((cell) => '"' + String(cell).replaceAll('"', '""') + '"');
    const content = `${Object.keys(csvRow).join(",")}\r\n${csvCells.join(",")}\r\n`;
    const importPath = `/auction-events/${fixtures.eventId}/result-import`;
    const first = await post(importPath, { content });
    assert.equal(first.status, 201, first.body);
    const replay = await post(importPath, { content });
    assert.equal(replay.status, 200, replay.body);
    const malformedContent = content.trimEnd() + ",T-E16-EXCEDENTE";
    const malformed = await post(importPath, { content: malformedContent });
    assert.equal(malformed.status, 207, malformed.body);
    assert.deepEqual(JSON.parse(malformed.body).data.rows, [{
      row: 2, status: "REJECTED", code: "CSV_COLUMN_COUNT",
      reason: "A quantidade de colunas da linha difere do cabeçalho.",
    }]);
    const persisted = await inTenant(async (tx) => {
      const attempt = await tx.auctionAttempt.findFirstOrThrow({ where: { tenant_id: tenantId, process_id: fixtures.importedId } });
      assert.equal(attempt.auctioned_on?.toISOString().slice(0, 10), auctionDay);
      const processes = await tx.impoundProcess.findMany({ where: { tenant_id: tenantId } });
      const imported = processes.find((process) => process.id === fixtures.importedId);
      assert.equal(imported?.frozen_at?.toISOString(), "2026-06-02T02:59:59.999Z");
      const winners = await tx.auctionSaleWinner.findMany({ where: { tenant_id: tenantId } });
      assert.deepEqual(winners.map((row) => [row.sale_id, row.name, row.document_type, row.document_number, row.recorded_by]),
        [[attempt.id, name, "OUTRO", document, userId]]);
      const batches = await tx.auctionResultImport.findMany({ where: { tenant_id: tenantId }, include: { rows: true } });
      assert.equal(batches.length, 2);
      assert.deepEqual(batches.flatMap((batch) => batch.rows.map((row) => row.status)), ["APPLIED"]);
      const charges = await tx.processCharge.findMany({ where: { tenant_id: tenantId } });
      const suspensions = await tx.impoundDailySuspension.findMany({ where: { tenant_id: tenantId } });
      const chain = await tx.custodyEvent.findMany({ where: { tenant_id: tenantId } });
      assert.deepEqual(chain.map((event) => event.type), ["AUCTION_SOLD"]);
      const outbox = await tx.impoundOutboxEvent.findMany({ where: { tenant_id: tenantId } });
      const audit = await tx.auditLog.findMany({ where: { tenant_id: tenantId } });
      assert.ok(audit.some((row) => row.action === "impound.custody_event.appended"));
      assert.ok(audit.some((row) => row.action === "auction.result.imported"));
      return { batches, chain, audit, outbox, attempt, processes, charges, suspensions };
    });
    assert.ok(logs.length >= 2);
    const originalSave = PrismaAuctionWinnerRepository.prototype.save;
    let attempted = false;
    t.mock.method(PrismaAuctionWinnerRepository.prototype, "save", async function (this: PrismaAuctionWinnerRepository, ...args: Parameters<typeof originalSave>) {
      await originalSave.apply(this, args);
      attempted = true;
      throw new AuctionError(409, "AUCTION_CONFLICT", "fixture_failure", "Falha simulada depois de inserir o arrematante.");
    });
    const rejected = await post(`/impound-processes/${fixtures.rejectedId}/auction/sale`, saleBody);
    assert.equal(rejected.status, 409, rejected.body);
    assert.equal(attempted, true);
    await inTenant(async (tx) => {
      const process = await tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, id: fixtures.rejectedId } });
      assert.equal(process.status, "LOTTED");
      assert.equal(process.frozen_at, null);
      assert.equal(await tx.auctionAttempt.count({ where: { tenant_id: tenantId, process_id: fixtures.rejectedId } }), 0);
      assert.equal(await tx.auctionSaleWinner.count({ where: { tenant_id: tenantId } }), 1);
      assert.equal(await tx.custodyEvent.count({ where: { tenant_id: tenantId, process_id: fixtures.rejectedId } }), 0);
    });
    assert.doesNotMatch(JSON.stringify({ first, replay, malformed, persisted, rejected, logs }), /T-E16-(?:NOME-|DOC-|EXCEDENTE)/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await client.$disconnect();
    await prisma.$disconnect();
  }
});
