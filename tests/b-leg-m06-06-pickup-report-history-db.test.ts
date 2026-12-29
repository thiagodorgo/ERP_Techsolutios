import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import express from "express";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

const sourceSystem = "patio_legacy";
const cutover = "2026-12-27";

test("T-ADB03 e T-ADB04 histórico — GET recorta a saída física antes de contar e paginar", async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "Esta prova exige o PostgreSQL de teste do backend-postgres.");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
  const { AuctionPickupReportService } = await import("../src/modules/auction/auction-pickup-report.service.js");
  const { PrismaAuctionPickupReportRepository } = await import("../src/modules/auction/auction-pickup-report.repository.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { legacyIssueKeyRef } = await import("../src/modules/legacy-import/legacy-import-issues.service.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const admin = createPrismaClient(databaseUrl);
  try {
    const role = await createEphemeralRole(admin, databaseUrl);
    try {
      const org = await seed();
      await seed();
      const report = new AuctionPickupReportService(
        new PrismaAuctionPickupReportRepository(role.client, cutover),
        new RlsUserAccessScopeRepository(role.client),
      );
      const app = express();
      app.use("/api/v1", createAuctionRouter(undefined, undefined, undefined, undefined, async () => report));
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-pickups`;
        async function get(user: string, query = "", expected = 200) {
          const response = await fetch(`${base}?${query}`, {
            headers: {
              "x-tenant-id": org.tenantId,
              "x-user-id": user,
              "x-role": "legacy_yard_supervisor,finance",
              "x-permissions": "impound:read,screen:patios.auctions,reports:money:read",
            },
          });
          const body = await response.json();
          assert.equal(response.status, expected, JSON.stringify(body));
          return body.data;
        }

        const legacy = "source=legacy";
        const period = "&released_from=2024-05-10&released_to_exclusive=2024-05-11";
        const tied = [org.first, org.second].sort();
        const ids = (page: { items: { id: string }[] }) => page.items.map(({ id }) => id);
        const first = await get(org.yardUser, legacy + period + "&limit=1");
        const second = await get(org.yardUser, legacy + period + "&limit=1&offset=1");
        const end = await get(org.yardUser, legacy + period + "&limit=1&offset=2");
        for (const page of [first, second, end]) {
          assert.deepEqual([page.total, page.pending_review_count, page.total_sold_amount], [2, 1, null], "T-ADB03: lote done e espera no recorte");
        }
        assert.deepEqual([ids(first), ids(second), ids(end)], [[tied[0]], [tied[1]], []]);
        assert.ok(!ids(await get(org.yardUser, legacy + period)).includes(org.openBatchPickup),
          "T-ADB03: saída com todos os campos presentes fica fora enquanto o lote está aberto");
        const asc = await get(org.yardUser, legacy + period + "&order=asc&plate=abc-1d23");
        assert.deepEqual(ids(asc), tied, "T-ADB03: origens distintas, mesma placa e saída");
        assert.deepEqual(
          Object.fromEntries(asc.items.map((item: { id: string; buyer: string | null }) => [item.id, item.buyer])),
          { [org.first]: "C. S.", [org.second]: null },
          "T-ADB03: a ficha identifica o arrematante com máscara e preserva o nome ausente",
        );
        assert.doesNotMatch(JSON.stringify(asc), /Comprador Sintético|PRIVADO|INCONFESSO|FISCAL-DIVERGENTE/);
        const all = await get(org.full, legacy);
        assert.deepEqual(ids(all), [org.next, ...[...tied, org.other, org.branchOnly, org.ambiguous, org.unlinked].sort()]);
        assert.equal(all.pending_review_count, 3);
        const branch = await get(org.branchUser, legacy + period);
        assert.deepEqual(ids(branch), [...tied, org.branchOnly].sort());
        assert.equal(branch.pending_review_count, 1);
        const filteredBranch = await get(org.full, legacy + "&branch_id=" + org.branch.id);
        assert.deepEqual(ids(filteredBranch), ids(branch));
        for (const id of [org.ambiguous, org.unlinked]) {
          const row = all.items.find((item: { id: string }) => item.id === id);
          assert.deepEqual([row.yard_id, row.branch_id], [null, null]);
        }
        const allowedYard = await get(org.full, legacy + "&yard_id=" + org.yard.id);
        assert.deepEqual(ids(allowedYard), [org.next, ...tied]);
        await get(org.yardUser, legacy + "&yard_id=" + org.yardB.id, 404);
        const empty = await get(org.empty, legacy);
        assert.deepEqual([empty.total, empty.pending_review_count, empty.items], [0, 0, []]);

        const dfe = await get(org.yardUser, legacy + "&dfe=000123");
        assert.deepEqual(dfe.items, [{
          id: org.first, source: "legacy", release_term: null, process_id: null, auction_event_id: null,
          lot_number: "07", seal: "L-1", plate: "ABC1D23", vehicle_brand: "Marca",
          vehicle_model: "Modelo", vehicle_color: "Azul", vehicle_type: null, removal_document: null,
          vehicle_chassis: null, process_status: null, owner_name: null, uop_name: null,
          yard_id: org.yard.id, yard_name: "Pátio A",
          branch_id: org.branch.id, branch_name: "Filial A", entered_at: "2024-04-10T03:00:00.000Z",
          released_at: "2024-05-10T03:00:00.000Z",
          dfe: { type: "NF-e", number: "000123", issued_at: "2024-05-09T00:00:00.000Z", status: null },
          transport: { modality: null }, sold_amount: null, currency: "BRL", buyer: "C. S.", collector_name: null, amount_pending_review: true,
        }], "T-ADB04: somente a ficha do veículo, sem chave, link ou conteúdo fiscal");
        const missing = await get(org.yardUser, legacy + period + "&status=dfe_missing");
        assert.deepEqual(ids(missing), [org.second]);
        assert.equal(missing.items[0].dfe, null);
        assert.equal((await get(org.full, legacy + "&dfe=FISCAL-DIVERGENTE")).total, 0);
        await get(org.full, "source=all", 400);
        const current = await get(org.full, "source=current");
        assert.deepEqual(current, await get(org.full));
        assert.deepEqual(ids(current), [org.pickup]);
        assert.deepEqual([current.items[0].source, current.items[0].sold_amount, current.total_sold_amount], ["current", "12.34", "12.34"]);
        assert.equal("pending_review_count" in current, false);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }

      await t.test("T-EXP-ADB01 — geração interna de atuais e acervo igual à lista e com trilha", async () => {
        const { buildAuctionPickupExport } = await import("../src/modules/auction/auction-pickup-report.export.js");
        const { AuctionPickupExportJobs, recordPrismaAuctionPickupExport } = await import("../src/modules/auction/auction-pickup-report.jobs.js");
        const actor: AuthenticatedActor = {
          tenantId: org.tenantId, userId: org.yardUser, roles: ["legacy_yard_supervisor"],
          explicitPermissions: true, permissions: ["impound:read", "screen:patios.auctions"],
        };
        const withMoney: AuthenticatedActor = { ...actor, permissions: [...actor.permissions, "reports:money:read"] };
        const period = { released_from: "2024-05-10", released_to_exclusive: "2024-05-11" };
        for (const [reader, query, format, plates, amount] of [
          [actor, { ...period, source: "current", yard_id: org.yard.id, plate: "ABC-1D23" }, "csv", ["ABC1D23"], null],
          [withMoney, { ...period, source: "current", yard_id: org.yard.id, plate: "ABC-1D23" }, "xlsx", ["ABC1D23"], "12.34"],
          [actor, { ...period, source: "legacy", yard_id: org.yard.id, dfe: "000123" }, "xlsx", ["ABC1D23"], null],
          [withMoney, { ...period, source: "legacy", yard_id: org.yard.id, status: "dfe_missing" }, "csv", ["ABC1D23"], null],
        ] as const) {
          const tasks: Array<() => Promise<void>> = [];
          const jobs = new AuctionPickupExportJobs(
            report, { async resolve() { return { actor: reader, key: "exportacao-teste" }; } },
            (event) => recordPrismaAuctionPickupExport(role.client, event),
            undefined, { schedule(task) { tasks.push(task); } },
          );
          const list = await report.list(reader, query);
          assert.equal(list.total, plates.length);
          assert.deepEqual(list.items.map((row) => row.plate), plates);
          assert.deepEqual(list.items.map((row) => row.sold_amount), [amount]);
          const { jobId } = await jobs.requestExport(reader, { ...query, limit: "1", offset: "1" }, format);
          const task = tasks.shift();
          assert.ok(task);
          await task();

          const result = await jobs.getExport(reader, jobId);
          assert.ok(result?.status === "ready");
          assert.deepEqual(result.file, buildAuctionPickupExport(format, list));
          const audit = await withTenantRls(admin, org.tenantId, (tx) => tx.auditLog.findMany({
            where: { tenant_id: org.tenantId, entity: "auction_pickups", entity_id: jobId },
          }));
          assert.equal(audit.length, 1);
          assert.equal(audit[0].actor_user_id, reader.userId);
          assert.equal(audit[0].action, "auction_pickup_export");
          assert.deepEqual(audit[0].metadata, {
            source: query.source, format, record_count: plates.length, money_restricted: list.money_restricted,
            personal_data: false, yard_id: org.yard.id, branch_id: null,
            released_from: "2024-05-10T03:00:00.000Z", released_to_exclusive: "2024-05-11T03:00:00.000Z",
            plate_filtered: "plate" in query, dfe_filtered: "dfe" in query,
            status: "status" in query ? query.status : "all", sort: "released_at", order: "desc",
          });
        }
      });
    } finally {
      await role.drop();
    }
  } finally {
    await admin.$disconnect();
  }

  async function seed() {
    const { id: tenantId } = await admin.tenant.create({
      data: { name: "Acervo sintético", slug: `acervo-retiradas-${randomUUID()}` },
    });
    return withTenantRls(admin, tenantId, async (tx) => {
      const tenant = { tenant_id: tenantId };
      const branch = await tx.branch.create({ data: { ...tenant, name: "Filial A", code: "A" } });
      const branchB = await tx.branch.create({ data: { ...tenant, name: "Filial B", code: "B" } });
      const yard = await tx.yard.create({ data: { ...tenant, branch_id: branch.id, name: "Pátio A", address: "Rua A", timezone: "America/Sao_Paulo" } });
      const yardB = await tx.yard.create({ data: { ...tenant, branch_id: branchB.id, name: "Pátio B", address: "Rua B", timezone: "America/Sao_Paulo" } });
      async function user(scope?: { scope_type: string; yard_id?: string; branch_id?: string }) {
        const { id } = await tx.user.create({ data: { ...tenant, name: "Consulta", email: `${randomUUID()}@example.invalid`, status: "active" } });
        if (scope) await tx.userAccessScope.create({ data: { ...tenant, ...scope, user_id: id, created_by: id, updated_by: id } });
        return id;
      }
      const full = await user({ scope_type: "ORGANIZATION" });
      const yardUser = await user({ scope_type: "YARD", yard_id: yard.id });
      const branchUser = await user({ scope_type: "BRANCH", branch_id: branch.id });
      const empty = await user();
      const batch = { ...tenant, scope: "archive", extractor_version: "1", transformer_version: "1", dictionary_version: "1" };
      const done = await tx.legacyImportBatch.create({ data: { ...batch, source_snapshot: "concluido", state: "done" } });
      const running = await tx.legacyImportBatch.create({ data: { ...batch, source_snapshot: "aberto", state: "running" } });
      const origin = { ...tenant, import_batch_id: done.id, source_system: sourceSystem };
      for (const [key, target] of [["1", yard.id], ["2", yardB.id], ["3", yard.id], ["3", yardB.id]]) {
        await tx.legacyRecordMap.create({ data: {
          ...origin, source_table: "patios", source_key: key, source_key_normalized: key,
          target_model: "Yard", target_id: target, relation_type: "1:N",
        } });
      }
      async function vehicle(key: string, fields: Prisma.InputJsonObject = {}, options: {
        batchId?: string; period?: string; branchId?: string;
      } = {}) {
        const row = await tx.historicalRecord.create({ data: {
          ...origin, import_batch_id: options.batchId ?? done.id, source_table: "veiculos", source_key: key,
          record_class: "historical", period_state: options.period ?? "historical", branch_id: options.branchId,
          payload_schema_version: "veiculos@2", content_ref: "PRIVADO",
          payload: {
            ve_id: key, ve_status: "11", ve_apagado: "N", ve_patio: "001", ve_data_saida: "2024-05-10",
            ve_data_entrada: "2024-04-10", ve_veic_placa: "ABC1D23", ve_prop_nome: "PRIVADO",
            ve_chave_dfe: "PRIVADO", ve_link_dfe: "PRIVADO", ...fields,
          },
        } });
        return row.id;
      }
      const first = await vehicle("001", {
        ve_tipo_dfe: "NF-e", ve_num_dfe: "000123", ve_data_dfe: "2024-05-09",
        ve_prop_nome: "Comprador Sintético",
        ve_leilao_lote: "07", ve_veic_lacre: "L-1", ve_veic_marca: "Marca", ve_veic_modelo: "Modelo",
        ve_veic_cor: "Azul", ve_valor: "100.00", ve_valor_pago: "90.00",
      }, { branchId: branch.id });
      const second = await vehicle("002", { ve_status: 11, ve_prop_nome: null }, { branchId: branch.id, period: "closed" });
      const next = await vehicle("003", { ve_data_saida: "2024-05-11" });
      const other = await vehicle("004", { ve_patio: "2" }, { branchId: branchB.id });
      const branchOnly = await vehicle("005", { ve_patio: null }, { branchId: branch.id });
      const ambiguous = await vehicle("006", { ve_patio: "3" });
      const unlinked = await vehicle("007", { ve_patio: "9" });
      const openBatchPickup = await vehicle("008", {}, { batchId: running.id });
      await vehicle("009", { ve_data_saida: null });
      await vehicle("010", { ve_data_saida: "2024-02-30" });
      await vehicle("011", { ve_status: "20" });
      await vehicle("012", {}, { period: "open" });
      await vehicle("013", { ve_apagado: "S" });
      await vehicle("000á", {}, { branchId: branch.id });
      await vehicle("014", { ve_patio: "2" });
      await vehicle("015", { ve_data_saida: "2024-05-11" });
      await tx.historicalRecord.create({ data: {
        ...origin, source_table: "documentos_fiscais", source_key: "001", record_class: "historical",
        period_state: "historical", payload_schema_version: "documentos_fiscais@1",
        payload: { df_id_veic: "001", df_placa: "ABC1D23", df_numero: "FISCAL-DIVERGENTE", df_json: { xml: "PRIVADO" } },
      } });
      for (const key of ["000á", "014", "015", "001", "002"]) {
        const resolved = key === "002";
        await tx.legacyImportIssue.create({ data: {
          ...tenant, import_batch_id: done.id, source_table: "veiculos",
          source_key_ref: legacyIssueKeyRef(sourceSystem, "veiculos", key),
          issue_code: "UNKNOWN_CODE", severity: key === "001" ? "info" : "review", reason: "INCONFESSO",
          ...(resolved ? { state: "resolved", resolved_by: full, resolved_at: new Date(), resolution_note: "Conferido" } : {}),
        } });
      }
      const pickup = await seedCurrent(tx, tenantId, full, yard.id, branch.id);
      return { tenantId, full, yardUser, branchUser, empty, yard, yardB, branch, first, second, next, other, branchOnly, ambiguous, unlinked, openBatchPickup, pickup };
    });
  }
});

async function seedCurrent(tx: Prisma.TransactionClient, tenantId: string, actor: string, yardId: string, branchId: string) {
  const [{ id: profileId }] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
    VALUES (${tenantId}::uuid, 'Autoridade A', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb)
    RETURNING id`;
  const [{ id: processId }] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes
      (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, status, entered_at)
    VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yardId}::uuid, ${branchId}::uuid, 'Autoridade', 'ABC1D23',
      'Marca', 'Modelo', 'Cor', 'TRANSFERRED_OUT', '2024-04-10T03:00:00Z')
    RETURNING id`;
  const common = { tenant_id: tenantId, process_id: processId };
  const party = await tx.party.create({ data: {
    tenant_id: tenantId, kind: "PERSON", display_name: "Pessoa sintética", document_type: "NONE",
    identity_confidence: "CONFIRMED", is_active: true,
  } });
  const [winner, collector] = await Promise.all(["AUCTION_WINNER", "RECIPIENT"].map((role) =>
    tx.processPartyRole.create({ data: { ...common, role, party_id: party.id, snapshot: {}, source: "MANUAL" } })));
  const auth = await tx.auctionPickupAuthorization.create({ data: {
    ...common, sold_round: 1, winner_party_id: party.id, winner_role_id: winner.id,
    collector_party_id: party.id, collector_role_id: collector.id, party_snapshot: {},
    restriction_alerts_snapshot: [], authorized_by: actor, term_template_version: "auction-pickup-v1",
    authorized_at: new Date("2024-05-09T15:00:00Z"), transport_snapshot: { modality: "TOWED" },
  } });
  await tx.auctionAttempt.create({ data: { ...common, round_number: 1, outcome: "SOLD", sold_amount: "12.34", lot_number: "01" } });
  const date = new Date("2024-05-10T03:00:00Z");
  const exit = await tx.processExit.create({ data: {
    ...common, kind: "AUCTION_PICKUP", destination_type: "AUCTION_WINNER", destination_label: "Arrematante",
    exit_at: date, recorded_at: date, created_by: actor,
  } });
  const pickup = await tx.auctionPickup.create({ data: {
    ...common, authorization_id: auth.id, process_exit_id: exit.id, picked_up_by_party_id: party.id,
    picked_up_at: date, recorded_by: actor, term_template_version: "auction-pickup-v1",
  } });
  return pickup.id;
}
