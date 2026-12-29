// B-GRV-CARGA-EXCLUIDOS — a carga dos veículos no Postgres, pelo caminho real: M08 (arquivo e pessoas) → M01 (processos)
// → M02 (vistorias), sob papel NOSUPERUSER NOBYPASSRLS. Só dado fictício.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { compileM01StatusMap, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import * as projection from "../src/modules/legacy-import/importers/m01-projection.js";
import { applyLegacyM01Projection, setLegacyM01ProjectionFailpointForTests } from "../src/modules/legacy-import/importers/m01-projection.import.js";
import { applyLegacySaleTx } from "../src/modules/legacy-import/importers/m06-legacy-sale.js";
import { LEGACY_M02_TABLE_SPECS } from "../src/modules/legacy-import/importers/m02.js";
import { applyLegacyM02Inspections } from "../src/modules/legacy-import/importers/m02.import.js";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { applyLegacyM08People } from "../src/modules/legacy-import/importers/m08.import.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { LegacyM01ProjectionSource } from "../src/modules/legacy-import/legacy-import.types.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "patio_legacy";
const CUTOVER = "2026-11-18";
type Row = Record<string, unknown>;
type World = Awaited<ReturnType<typeof createWorld>>;

const csv = (file: string): string[][] => readFileSync(`docs/migracao-legado/${file}`, "utf8").trimEnd().split(/\r?\n/).slice(1).map((line) => line.split(";"));
const VEHICLE_COLUMNS = csv("esquema-esperado.csv").filter(([table]) => table === "veiculos").map(([, column]) => column!);
const ADDITIONAL_COLUMNS = csv("esquema-esperado.csv").filter(([table]) => table === "veiculos_adicional").map(([, column]) => column!);
const M08_INVENTORY = csv("inventario-esquema-m08.csv").map((fields) => ({ itemId: fields[0]!, description: fields[3]!, usage: fields[5]! }));
const STATUS_MAP = compileM01StatusMap(parseM01Delimited(readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER));

/** Linha completa de `veiculos`, válida e em pátio; nenhum valor é de veículo ou pessoa real. */
function vehicle(id: string, overrides: Row = {}): Row {
  return {
    ...Object.fromEntries(VEHICLE_COLUMNS.map((column) => [column, ""])),
    ve_id: id, ve_empresa: "E1", ve_patio: "P1", ve_origem: "O1", ve_status: "5", ve_confirmado: "S", ve_apagado: "N",
    ve_data_entrada: "2026-03-10", ve_hora_entrada: "14:05", ve_prop_nome: "Pessoa Ficticia", ve_prop_cpfcnpj: "52998224725",
    ...overrides,
  };
}

if (!connectionString) {
  test("B-GRV-CARGA-EXCLUIDOS DB exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  test("carga: quitado no antigo nao e cobrado nem sai sem conferencia", async () => {
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    const world = await createWorld("t12");
    try {
      const rows = [vehicle("1", { ve_status: "9" })];
      const catalog = await world.db.serviceCatalog.create({ data: { tenant_id: world.tenantId, name: "Diaria ficticia" } });
      const table = await world.db.priceTable.create({ data: { tenant_id: world.tenantId, name: "Tabela ficticia", currency: "BRL", status: "published", is_active: true } });
      const tariff = await world.db.tariff.create({ data: { tenant_id: world.tenantId, price_table_id: table.id, service_catalog_id: catalog.id, name: "Diaria ficticia", billing_mode: "DAILY", unit_price: "10.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
      await world.db.jurisdictionProfile.update({ where: { id: world.profileId }, data: { daily_service_catalog_id: catalog.id } });
      await world.archive(rows);
      await world.project({ excludedSignals: signalsOf(rows) });
      const processId = await world.processIdOf("1");
      const charges = new ChargeService(new RlsPrismaChargeRepository(world.role.client as PrismaClient), async () => ({ id: tariff.id, unitPrice: 10, currency: "BRL" }) as never);
      const at = new Date("2026-03-20T18:00:00Z");
      assert.deepEqual(await charges.accrueProcess(world.tenantId, processId, at), { examined: true, accrued: 0, errors: 1 });
      assert.equal(await world.db.processCharge.count({ where: { tenant_id: world.tenantId, process_id: processId } }), 0);
      await world.db.impoundProcess.update({ where: { id: processId }, data: { status: "RELEASE_IN_PROGRESS", frozen_at: at } });
      const release = await world.db.impoundRelease.create({ data: {
        tenant_id: world.tenantId, process_id: processId, kind: "STANDARD", status: "AUTHORIZED", recipient_name: "Pessoa ficticia",
        recipient_phone: "11000000000", recipient_street: "Rua ficticia", authority_approved_at: at, authority_approved_by: world.userId,
      } });
      const repo = new RlsPrismaReleaseRepository(world.role.client as PrismaClient);
      await assert.rejects(repo.consumeReleaseAtomic({ tenantId: world.tenantId, processId, releaseId: release.id,
        expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "0.00", overAccruedDailyIds: [], eventPayload: { event: "RELEASE" },
        actorId: world.userId, occurredAt: at, chargeBasis: { expectedDailyCount: 0, enteredAt: new Date("2026-03-10T17:05:00Z"), frozenAt: at },
      }), (error: unknown) => (error as { reason?: string }).reason === "legacy_billed_period_unconfirmed");
      assert.equal((await world.db.impoundRelease.findUniqueOrThrow({ where: { id: release.id } })).status, "AUTHORIZED");
      await world.db.impoundProcess.update({ where: { id: processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
      await world.db.legacyBilledPeriodCheck.create({ data: { tenant_id: world.tenantId, impound_process_id: processId, status: "confirmed", checked_by: world.userId, legacy_billed_through: new Date("2026-03-14T00:00:00Z"), other_charges: "none", other_charge_ids: [] } });
      await charges.accrueProcess(world.tenantId, processId, at);
      const daily = await world.db.processCharge.findMany({ where: { tenant_id: world.tenantId, process_id: processId, kind: "DAILY" }, orderBy: { ref_date: "asc" } });
      assert.deepEqual(daily.map((item) => item.ref_date?.toISOString().slice(0, 10)), ["2026-03-15", "2026-03-16", "2026-03-17", "2026-03-18", "2026-03-19"]);
    } finally { await world.close(); }
  });

  test("carga: restricoes do antigo entram e nada consta nao", async () => {
    const world = await createWorld("t13");
    try {
      const rows = [vehicle("1"), vehicle("2")];
      await world.archive(rows, world.batch, [
        { vea_id: "2", vea_id_veic: "1", vea_tem_renajud: "S", vea_financiado: "S", vea_roubo: "S", vea_bloqueio: "2", vea_empresa: "E1" },
        { vea_id: "9", vea_id_veic: "2", vea_bloqueio: "1", vea_empresa: "E1" },
      ]);
      await world.project({ excludedSignals: signalsOf(rows) });
      const [first, second] = [await world.processIdOf("1"), await world.processIdOf("2")];
      const restrictions = await world.db.processLegalRestriction.findMany({ where: { tenant_id: world.tenantId }, orderBy: { type: "asc" } });
      assert.deepEqual(restrictions.map((r) => [r.process_id, r.type]), [[first, "BLOCK"], [first, "FINANCING"], [first, "RENAJUD"], [first, "THEFT"]]);
      assert.notEqual(first, second);
    } finally { await world.close(); }
  });

  test("M01-12b: runner importa a venda do leiloado e segura o pátio não mapeado", async () => {
    const world = await createWorld("m0112b");
    try {
      const rows = [
        vehicle("1"),
        vehicle("8", { ve_status: "8" }),
        vehicle("3", { ve_patio: "P-B" }),
      ];
      await world.archive(rows);
      const run = () => world.run({ existingBatchId: world.batchId, excludedSignals: signalsOf(rows), rows });
      const first = await run();
      const checkpoint = (first.checkpoint as { m01: Row }).m01;
      assert.deepEqual({ total: checkpoint.total, projected: checkpoint.projected, held: checkpoint.held }, { total: 3, projected: 2, held: 1 });
      assert.deepEqual(checkpoint.pendingByReason, { patio_nao_mapeado: 1 });
      const where = { tenant_id: world.tenantId };
      const maps = await world.db.legacyRecordMap.findMany({ where: { ...where, target_model: "ImpoundProcess" } });
      assert.deepEqual(maps.map((map) => map.source_key).sort(), ["1", "8"]);
      assert.equal(await world.db.impoundProcess.count({ where }), 2);
      const issuesBefore = await world.db.legacyImportIssue.count({ where });
      const again = await run();
      assert.deepEqual([again.rows_read, again.rows_written, again.rows_held], [first.rows_read, first.rows_written, first.rows_held]);
      assert.equal(await world.db.impoundProcess.count({ where }), 2);
      assert.equal(await world.db.legacyImportIssue.count({ where }), issuesBefore);
    } finally {
      await world.close();
    }
  });

  test("carga: excluido fica no arquivo e a conta fecha", async () => {
    const world = await createWorld("t02");
    try {
      const rows = [vehicle("1"), vehicle("2", { ve_apagado: "" }), vehicle("3", { ve_apagado: null })];
      let id = 100;
      for (const status of STATUS_MAP.keys()) {
        for (const exit of ["", "2026-04-02"]) rows.push(vehicle(String(id++), { ve_status: status, ve_data_saida: exit, ve_apagado: "S" }));
      }
      await world.archive(rows);
      const before = await world.db.historicalRecord.findMany({ where: { tenant_id: world.tenantId }, orderBy: { id: "asc" } });
      const run = () => world.run({ existingBatchId: world.batchId, excludedSignals: signalsOf(rows), rows });
      const batch = await run();
      const checkpoint = (batch.checkpoint as { m01: Row }).m01;
      assert.deepEqual(
        { total: checkpoint.total, projected: checkpoint.projected, held: checkpoint.held, excluded: checkpoint.excluded, alreadyLoaded: checkpoint.alreadyLoaded },
        { total: 49, projected: 1, held: 2, excluded: 46, alreadyLoaded: 0 },
        "lidas = processos + espera + excluídos",
      );
      assert.deepEqual(checkpoint.pendingByReason, { marca_exclusao_indefinida: 2 });
      assert.deepEqual(checkpoint.excludedByReason, { nada_preso: 46 });
      const maps = await world.db.legacyRecordMap.findMany({ where: { tenant_id: world.tenantId, target_model: "ImpoundProcess" } });
      assert.deepEqual(maps.map((map) => map.source_key), ["1"], "só o válido tem processo e mapa");
      assert.equal(await world.db.impoundProcess.count({ where: { tenant_id: world.tenantId } }), 1);
      assert.equal(await world.db.processCharge.count({ where: { tenant_id: world.tenantId } }), 0);
      assert.equal(await world.db.yardSpot.count({ where: { tenant_id: world.tenantId, current_process_id: { not: null } } }), 0);
      assert.deepEqual(await world.db.historicalRecord.findMany({ where: { tenant_id: world.tenantId }, orderBy: { id: "asc" } }), before, "o arquivo fica igual byte a byte");
      assert.equal(before.filter((record) => record.source_table === "veiculos").length, 49);
      assert.equal(before.filter((record) => record.source_table === "veiculos_adicional").length, 1);
      assert.equal(await world.db.party.count({ where: { tenant_id: world.tenantId } }), 1, "a pessoa existe só pelos não excluídos, uma vez");

      // O mesmo lote de novo não muda os totais: o excluído e o já carregado contam uma vez só.
      const again = await run();
      const totals = (value: typeof batch) => [value.rows_read, value.rows_written, value.rows_held];
      assert.deepEqual(totals(again), totals(batch));
      assert.equal((again.checkpoint as { m01: Row }).m01.alreadyLoaded, 1);
    } finally {
      await world.close();
    }
  });

  test("carga: excluido com dinheiro vai para a lista", async () => {
    const world = await createWorld("t03");
    try {
      const rows = [
        vehicle("1", { ve_apagado: "S", ve_data_pagto: "2026-05-01" }), vehicle("2", { ve_apagado: "S" }), vehicle("3", { ve_apagado: "S" }),
        vehicle("4", { ve_apagado: "S" }), vehicle("5", { ve_apagado: "S" }), vehicle("6", { ve_apagado: "S", ve_qnt_foto_reparo: "3" }),
        vehicle("7", { ve_apagado: "S" }), vehicle("8"),
      ];
      const signals = signalsOf(rows, {
        receivables: [
          { ct_docto: "2", ct_receber_pagar: "R", ct_quitado: "S", ct_canc: null, ct_apagado: null },
          { ct_docto: "4", ct_receber_pagar: "R", ct_quitado: "N", ct_canc: "N", ct_apagado: "N" },
        ],
        currentAccount: [{ cc_docto: "3", cc_pago: "N", cc_status_nome: "Pagamento Autorizado" }],
        vehicleItems: [{ vei_id_veic: "5", vei_travado: "S", vei_apagado: "S" }, { vei_id_veic: "2", vei_travado: "S" }],
      });
      await world.archive(rows);

      // Sem o levantamento, recusa antes de criar o lote; pela metade, recusa antes de criar processo.
      const batches = await world.db.legacyImportBatch.count({ where: { tenant_id: world.tenantId } });
      await assert.rejects(world.run({ excludedSignals: undefined as never, rows }), /^Error: legacy_m01_excluded_signals_missing$/);
      assert.equal(await world.db.legacyImportBatch.count({ where: { tenant_id: world.tenantId } }), batches);
      const partial = new Map(signals);
      partial.delete("7");
      await assert.rejects(world.project({ excludedSignals: partial }), /^Error: legacy_m01_excluded_signals_incomplete$/);
      assert.equal(await world.db.impoundProcess.count({ where: { tenant_id: world.tenantId } }), 0);

      const result = await world.project({ excludedSignals: signals });
      assert.deepEqual({ total: result.total, projected: result.projected, held: result.held, excluded: result.excluded }, { total: 8, projected: 1, held: 0, excluded: 7 });
      assert.deepEqual(result.excludedByReason, { dinheiro_recebido: 3, cobranca_aberta: 1, item_travado: 1, foto_ou_vistoria: 1, nada_preso: 1 });
      const issues = await world.db.legacyImportIssue.findMany({ where: { tenant_id: world.tenantId } });
      assert.deepEqual(issues.map((issue) => issue.reason).sort(), [
        "excluido_no_antigo;cobranca_aberta", "excluido_no_antigo;dinheiro_recebido", "excluido_no_antigo;dinheiro_recebido",
        "excluido_no_antigo;dinheiro_recebido;item_travado", "excluido_no_antigo;item_travado",
      ].sort(), "um por excluído com dinheiro; só foto e nada preso não viram pendência");
      assert.ok(issues.every((issue) => issue.state === "open" && issue.severity === "review" && issue.source_table === "veiculos"));
      assert.equal(await world.db.impoundProcess.count({ where: { tenant_id: world.tenantId } }), 1);
      assert.equal(await world.db.processCharge.count({ where: { tenant_id: world.tenantId } }), 0, "o dinheiro do excluído não é lançado");
    } finally {
      await world.close();
    }
  });

  test("carga: recarga nao toca processo nem duplica promovido", async (t) => {
    await t.test("mesmo lote retomado depois de uma queda: sem pendência, sem repetir, sem tocar", async () => {
      const world = await createWorld("t04a");
      try {
        const rows = Array.from({ length: 60 }, (_, index) => vehicle(String(1000 + index), { ve_veic_placa: `ABC1${String(100 + index)}` }));
        rows.push(vehicle("2000", { ve_apagado: "S", ve_data_pagto: "2026-05-01" }), vehicle("2001", { ve_confirmado: "N" }));
        await world.archive(rows);
        setLegacyM01ProjectionFailpointForTests((key) => { if (key === "1055") throw new Error("queda_no_meio"); });
        await assert.rejects(world.project({ excludedSignals: signalsOf(rows) }), /queda_no_meio/);
        setLegacyM01ProjectionFailpointForTests(null);
        assert.equal(await world.db.impoundProcess.count({ where: { tenant_id: world.tenantId } }), 50, "a primeira fatia ficou");
        const resumed = await world.project({ excludedSignals: signalsOf(rows) });
        assert.deepEqual([resumed.total, resumed.projected, resumed.alreadyLoaded, resumed.held, resumed.excluded], [62, 10, 50, 1, 1]);
        assert.deepEqual(resumed.pendingByReason, { entrada_nao_confirmada: 1 });
        const loaded = await world.snapshot();
        assert.equal(loaded.processes.length, 60);
        assert.deepEqual(loaded.issues.map((issue) => issue.reason).sort(), ["entrada_nao_confirmada", "excluido_no_antigo;dinheiro_recebido"]);
        await world.archive(rows);
        const again = await world.project({ excludedSignals: signalsOf(rows) });
        assert.deepEqual([again.projected, again.alreadyLoaded, again.held, again.excluded], [0, 60, 1, 1]);
        assert.deepEqual(await world.snapshot(), loaded, "repetir não duplica, não altera e não cria pendência");
      } finally {
        setLegacyM01ProjectionFailpointForTests(null);
        await world.close();
      }
    });

    await t.test("lote novo do mesmo snapshot reutiliza o acervo sem duplicar processos ou mapas", async () => {
      const world = await createWorld("t04b");
      try {
        const rows = [vehicle("1", { ve_veic_placa: "ABC1234" }), vehicle("2", { ve_apagado: "S", ve_data_pagto: "2026-05-01" })];
        await world.archive(rows);
        await world.project({ excludedSignals: signalsOf(rows) });
        const loaded = await world.snapshot();
        assert.equal(loaded.processes.length, 1);
        const second = await world.newBatch();
        await world.archive(rows, second);
        const replay = await world.project({ excludedSignals: signalsOf(rows) }, second);
        assert.deepEqual([replay.projected, replay.held, replay.excluded], [0, 1, 1]);
        assert.deepEqual(replay.pendingByReason, { duplicado_destino_existente: 1 });
        const { issues, ...after } = await world.snapshot();
        const { issues: originalIssues, ...before } = loaded;
        assert.deepEqual(after, before);
        assert.deepEqual(issues.filter((issue) => issue.import_batch_id !== second.id), originalIssues);
        assert.deepEqual(issues.filter((issue) => issue.import_batch_id === second.id).map(({ reason }) => reason).sort(),
          ["duplicado_destino_existente", "excluido_no_antigo;dinheiro_recebido"]);
      } finally {
        await world.close();
      }
    });

    await t.test("linha que mudou no antigo é recusada pela carga de pessoas, sem gravar e sem mostrar o dado", async () => {
      const world = await createWorld("t04c");
      try {
        await world.archive([vehicle("777123", { ve_veic_placa: "ABC1234" })]);
        const loaded = await world.snapshot();
        for (const batch of [world.batch, await world.newBatch()]) {
          await assert.rejects(world.archive([vehicle("777123", { ve_veic_placa: "XYZ9A87", ve_apagado: "S" })], batch), (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /source_record_changed:veiculos:[0-9a-f]{64}$/);
            assert.doesNotMatch(error.message, /XYZ9A87|ABC1234|777123/);
            return true;
          });
          assert.deepEqual(await world.snapshot(), loaded);
        }
      } finally {
        await world.close();
      }
    });

    await t.test("excluído que já era processo de carga anterior: processo intocado e aviso na lista", async () => {
      const world = await createWorld("t04d");
      try {
        // O arquivo é imutável: pela M08 a marca não muda depois. O mapa anterior é montado à mão, e isso é declarado.
        await world.archive([vehicle("1", { ve_apagado: "S" }), vehicle("2")]);
        const process = await world.processByHand();
        await world.db.legacyRecordMap.create({ data: {
          tenant_id: world.tenantId, source_system: SOURCE_SYSTEM, source_table: "veiculos", source_key: "1", source_key_normalized: "1",
          target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: (await world.newBatch()).id,
        } });
        const result = await world.project({ excludedSignals: new Map([["1", []]]) });
        assert.deepEqual([result.projected, result.held, result.excluded], [1, 0, 1]);
        assert.deepEqual(result.noticesByReason, { excluido_no_antigo_depois_da_carga: 1 });
        assert.deepEqual(await world.db.impoundProcess.findUniqueOrThrow({ where: { id: process.id } }), process);
        const issues = await world.db.legacyImportIssue.findMany({ where: { tenant_id: world.tenantId } });
        assert.deepEqual(issues.map((issue) => issue.reason), ["excluido_no_antigo_depois_da_carga"]);
      } finally {
        await world.close();
      }
    });

    await t.test("promovido à mão não ganha o segundo processo", async () => {
      const world = await createWorld("t04e");
      try {
        await world.archive([vehicle("1", { ve_status: "6", ve_data_saida: "2026-04-02" }), vehicle("2")]);
        const record = await world.db.historicalRecord.findFirstOrThrow({ where: { tenant_id: world.tenantId, source_key: "1" } });
        const process = await world.processByHand();
        await world.db.historicalLink.create({ data: {
          tenant_id: world.tenantId, historical_record_id: record.id, target_entity_type: "impound_process", target_entity_id: process.id,
          relation: "promoted_to_work", match_confidence: "exact",
        } });
        const result = await world.project({ excludedSignals: new Map() });
        assert.deepEqual([result.projected, result.held], [1, 1]);
        assert.deepEqual(result.pendingByReason, { ja_promovido_do_arquivo: 1 });
        assert.equal(await world.db.impoundProcess.count({ where: { tenant_id: world.tenantId } }), 2);
        assert.deepEqual(await world.db.impoundProcess.findUniqueOrThrow({ where: { id: process.id } }), process);
      } finally {
        await world.close();
      }
    });

    await t.test("fonte vazia é erro", async () => {
      const world = await createWorld("t04f");
      try {
        await assert.rejects(world.project({ excludedSignals: new Map() }), /^Error: legacy_m01_source_empty$/);
      } finally {
        await world.close();
      }
    });
  });

  test("edital: veiculo excluido no antigo nao sai", async () => {
    const { PrismaNotificationEdictRepository } = await import("../src/modules/reports/notification-edict.repository.js");
    const world = await createWorld("t07");
    try {
      for (const [key, mark] of [["1", "N"], ["2", "S"], ["3", ""], ["4", null]] as const) {
        await world.db.historicalRecord.create({ data: {
          tenant_id: world.tenantId, source_system: SOURCE_SYSTEM, source_table: "veiculos", source_key: key, record_class: "historical",
          period_state: "closed", business_date: new Date("2026-11-10T12:00:00.000Z"), payload_schema_version: "veiculos@2",
          payload: { ve_veic_placa: `ABC123${key}`, ve_apagado: mark },
        } });
      }
      const { rows } = await new PrismaNotificationEdictRepository(world.role.client as PrismaClient).list({
        tenantId: world.tenantId, kind: "COMPLEMENTARY_EDICT", from: new Date("2026-11-01T03:00:00.000Z"), toExclusive: new Date("2026-12-01T03:00:00.000Z"),
      } as never);
      assert.deepEqual(rows.map((row) => row.plate), ["ABC1231"], "só o válido; marca vazia ou nula também ficava escondida no antigo");
    } finally {
      await world.close();
    }
  });

  test("carga: busca por placa acha o veiculo carregado", async (t) => {
    const world = await createWorld("t09");
    try {
      const rows = [
        vehicle("1", {
          ve_veic_placa: "abc-1d23", ve_veic_chassi: "9BW ZZZ377VT004251", ve_veic_renavan: "00123456789", ve_veic_marca: "Marca F",
          ve_veic_modelo: "Modelo F", ve_veic_cor: "Azul", ve_veic_ano: "2019/2020", ve_veic_motor: "MOT1", ve_veic_lacre: "LAC1",
        }),
        vehicle("2", { ve_veic_placa: "XYZ1234", ve_veic_chassi: "9BWZZZ377VT004252" }),
        vehicle("3", { ve_veic_placa: "XYZ-1234", ve_veic_chassi: "9BWZZZ377VT004253" }),
        vehicle("4", { ve_veic_placa: "SEM PLACA" }),
        vehicle("5", { ve_veic_placa: "AB123CD" }),
        vehicle("6", { ve_veic_placa: "QWE1R23", ve_status: "6", ve_data_saida: "2026-04-02" }),
      ];
      await world.archive(rows);
      const result = await world.project({ excludedSignals: new Map() });
      assert.deepEqual([result.projected, result.held], [6, 0], "aviso de placa não é espera");
      assert.deepEqual(result.noticesByReason, { placa_repetida_no_patio: 2, placa_fora_do_formato: 1 });
      const notices = await world.db.legacyImportIssue.findMany({ where: { tenant_id: world.tenantId } });
      assert.deepEqual(notices.map((issue) => `${issue.severity}:${issue.reason}`).sort(), ["info:placa_fora_do_formato", "info:placa_repetida_no_patio", "info:placa_repetida_no_patio"]);

      const get = await serveProcesses(t, world, { [world.userId]: [{ scope_type: "ORGANIZATION" }] });
      const processId = await world.processIdOf("1");
      for (const search of ["ABC1D23", "ABC-1D23", "abc 1d23", "abc-1d23"]) {
        assert.deepEqual(await get(world.userId, search), [processId], `busca ${search}`);
      }
      assert.equal((await get(world.userId, "XYZ-1234")).length, 2, "placa repetida: os dois veículos, cada um no seu processo");
      assert.deepEqual(await get(world.userId, "QWE1R23"), [await world.processIdOf("6")], "o encerrado também é achado");

      const saved = await world.db.impoundProcess.findUniqueOrThrow({ where: { id: processId } });
      assert.deepEqual(
        [saved.vehicle_plate, saved.vehicle_chassis, saved.vehicle_renavam, saved.vehicle_brand, saved.vehicle_model, saved.vehicle_color,
          saved.vehicle_year, saved.engine_number, saved.seal_number, saved.vehicle_unidentified, saved.unidentified_reason],
        ["ABC1D23", "9BWZZZ377VT004251", "00123456789", "Marca F", "Modelo F", "Azul", 2019, "MOT1", "LAC1", false, null],
      );
      const noPlate = await world.db.impoundProcess.findUniqueOrThrow({ where: { id: await world.processIdOf("4") } });
      assert.deepEqual([noPlate.vehicle_plate, noPlate.vehicle_unidentified], [null, true]);
      assert.equal(noPlate.unidentified_reason, "sem placa, chassi ou RENAVAM válidos no sistema antigo");
      const foreign = await world.db.impoundProcess.findUniqueOrThrow({ where: { id: await world.processIdOf("5") } });
      assert.deepEqual([foreign.vehicle_plate, foreign.vehicle_unidentified], ["AB123CD", true], "fora do formato: acha, mas não identifica");
    } finally {
      await world.close();
    }
  });

  test("carga: busca por placa nao traz veiculo pelo RENAVAM", async () => {
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { InMemoryImpoundRepository } = await import("../src/modules/impound/impound.repository.js");
    const world = await createWorld("t09b");
    try {
      // Os RENAVAM de 3 a 14 contêm "1234" e "123": eram trazidos pela busca de placa.
      const rows = [
        vehicle("1", { ve_veic_placa: "XYZ1234", ve_veic_renavan: "00987650001" }), vehicle("2", { ve_veic_placa: "ABC1D23", ve_veic_chassi: "9BWZZZ377VT004251" }),
        ...Array.from({ length: 12 }, (_, index) => vehicle(String(3 + index), { ve_veic_placa: `QWE${index % 10}R${10 + index}`, ve_veic_renavan: `0012345${String(6000 + index)}` })),
      ];
      await world.archive(rows);
      await world.project({ excludedSignals: new Map() });
      const database = new RlsPrismaImpoundRepository(world.role.client as PrismaClient);
      const memory = new InMemoryImpoundRepository();
      const keyOf = new Map<string, string>();
      for (const row of rows) {
        const id = await world.processIdOf(String(row.ve_id));
        keyOf.set(id, String(row.ve_id));
        (memory as unknown as { processes: Map<string, unknown> }).processes.set(id, await database.findProcessById(world.tenantId, id));
      }
      const find = async (search: string, page = { limit: 50, offset: 0 }) => {
        const [db, mem] = await Promise.all([database, memory].map(async (repository) => {
          const result = await repository.listProcesses({ tenantId: world.tenantId, search, ...page } as never);
          return { keys: result.items.map((item) => keyOf.get(item.id)!).sort((a, b) => Number(a) - Number(b)), total: result.total };
        }));
        assert.equal(mem!.total, db!.total, `memória e banco com o mesmo total: ${search}`);
        if (page.offset === 0 && page.limit === 50) assert.deepEqual(mem!.keys, db!.keys, `memória e banco iguais: ${search}`);
        return db!;
      };
      for (const search of ["XYZ-1234", "xyz 1234", "XYZ1234"]) assert.deepEqual(await find(search), { keys: ["1"], total: 1 }, search);
      for (const search of ["ABC1D23", "ABC-1D23", "abc1d23"]) assert.deepEqual(await find(search), { keys: ["2"], total: 1 }, search);
      for (const search of ["00987650001", "009.876.500-01", "98765", "987.65", "98 765"]) assert.deepEqual(await find(search), { keys: ["1"], total: 1 }, `RENAVAM ${search}`);
      for (const search of ["9BWZZZ377VT004251", "9bw zzz 377", "377VT"]) assert.deepEqual(await find(search), { keys: ["2"], total: 1 }, `chassi ${search}`);
      assert.equal((await find("0012345")).total, 12, "parte do RENAVAM acha todos os que a têm");
      const pages = [await find("0012345", { limit: 5, offset: 0 }), await find("0012345", { limit: 5, offset: 5 }), await find("0012345", { limit: 5, offset: 10 })];
      assert.deepEqual(pages.map((page) => [page.keys.length, page.total]), [[5, 12], [5, 12], [2, 12]]);
      assert.equal(new Set(pages.flatMap((page) => page.keys)).size, 12, "nenhum repetido entre as páginas");
    } finally {
      await world.close();
    }
  });

  test("consulta por placa devolve a passagem aberta", async () => {
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { InMemoryImpoundRepository } = await import("../src/modules/impound/impound.repository.js");
    const world = await createWorld("t10");
    try {
      type Passage = { readonly status: string; readonly declared_entered_at: Date; readonly created_at: Date; readonly vehicle_plate: string };
      const createdAt = new Date("2026-11-18T12:00:00.000Z");
      const passage = (status: string, entry: string): Passage => ({ status, declared_entered_at: new Date(`${entry}T12:00:00.000Z`), created_at: createdAt, vehicle_plate: "ABC1234" });
      const open = passage("ACTIVE_CUSTODY", "2020-01-01");
      const openNewer = passage("RECEPTION", "2026-02-01");
      const [closedOld, closedNew] = [passage("CLOSED", "2019-01-01"), passage("RELEASED", "2021-01-01")];
      const cases: { readonly label: string; readonly passages: readonly Passage[]; readonly expected: Passage }[] = [
        { label: "duas abertas: a de entrada mais recente", passages: [openNewer, open], expected: openNewer },
        { label: "só encerradas: a de entrada mais recente", passages: [closedOld, closedNew], expected: closedNew },
      ];
      // Encerrada com entrada MAIS NOVA que a da aberta, criadas no mesmo instante, nas duas ordens de gravação.
      for (const status of ["CLOSED", "RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CANCELLED"]) {
        const closed = passage(status, "2026-06-01");
        cases.push({ label: `aberta e depois ${status}`, passages: [open, closed], expected: open });
        cases.push({ label: `${status} e depois aberta`, passages: [closed, open], expected: open });
      }
      const repository = new RlsPrismaImpoundRepository(world.role.client as PrismaClient);
      for (const { label, passages, expected } of cases) {
        await world.db.impoundProcess.deleteMany({ where: { tenant_id: world.tenantId } });
        const memory = new InMemoryImpoundRepository();
        let expectedId = "";
        for (const data of passages) {
          const row = await world.processByHand(data);
          (memory as unknown as { processes: Map<string, unknown> }).processes.set(row.id, await repository.findProcessById(world.tenantId, row.id));
          if (data === expected) expectedId = row.id;
        }
        assert.equal((await repository.findLatestByPlate(world.tenantId, "ABC1234"))?.id, expectedId, `banco: ${label}`);
        assert.equal((await memory.findLatestByPlate(world.tenantId, "abc-1234"))?.id, expectedId, `memória: ${label}`);
      }
      assert.equal(await repository.findLatestByPlate(world.tenantId, "XYZ1234"), undefined);
    } finally {
      await world.close();
    }
  });

  test("carga: outra organizacao e outro patio nao veem", async (t) => {
    const a = await createWorld("t14a");
    const b = await createWorld("t14b");
    try {
      const posture = await a.role.client.$queryRawUnsafe<unknown[]>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      // A mesma chave antiga nas duas; em B ela é excluída com dinheiro, em A é válida.
      const rowsB = [vehicle("1", { ve_apagado: "S", ve_data_pagto: "2026-05-01" }), vehicle("2", { ve_veic_placa: "ABC1234" })];
      await b.archive(rowsB);
      await b.project({ excludedSignals: signalsOf(rowsB) });
      const beforeB = await b.snapshot();
      assert.deepEqual([beforeB.processes.length, beforeB.issues.length], [1, 1], "B tem dado efetivo");

      const rowsA = [vehicle("1", { ve_veic_placa: "ABC1234" }), vehicle("2", { ve_veic_placa: "XYZ1234", ve_patio: "P2" }), vehicle("3", { ve_confirmado: "N" })];
      await a.archive(rowsA);
      // Papel COM bypass: só o filtro explícito separa as organizações, então toda operação tem de o carregar.
      const seen: { model: string; tenant: unknown }[] = [];
      const spied = a.db.$extends({ query: { $allModels: { async $allOperations({ model, args, query }) {
        const { where, data } = args as { where?: Row; data?: Row };
        if (model !== "LegacyImportTenantLease") seen.push({ model, tenant: (where ?? data)?.tenant_id });
        return query(args);
      } } } }) as unknown as PrismaClient;
      const result = await a.project({ excludedSignals: new Map() }, a.batch, spied);
      assert.deepEqual([result.projected, result.held, result.excluded], [2, 1, 0], "nada de B muda a carga de A");
      for (const model of ["HistoricalRecord", "HistoricalLink", "LegacyRecordMap", "JurisdictionProfile", "ImpoundProcess", "LegacyImportIssue"]) {
        assert.ok(seen.some((entry) => entry.model === model), `controle: a carga usa ${model}`);
      }
      assert.deepEqual(seen.filter((entry) => entry.tenant !== a.tenantId), [], "toda operação da carga leva a organização do lote");
      assert.deepEqual(await b.snapshot(), beforeB, "B intacta byte a byte");

      const yardUser = "00000000-0000-4000-8000-0000000000a1";
      const get = await serveProcesses(t, a, { [a.userId]: [{ scope_type: "ORGANIZATION" }], [yardUser]: [{ scope_type: "YARD", yard_id: a.yardId }] });
      const [one, two] = [await a.processIdOf("1"), await a.processIdOf("2")];
      assert.deepEqual(await get(a.userId, "ABC1234"), [one], "a placa igual em B não aparece para A");
      assert.deepEqual(await get(yardUser, "ABC1234"), [one], "controle: o pátio dele");
      assert.deepEqual(await get(yardUser, "XYZ1234"), [], "a busca não mostra o outro pátio");
      assert.equal(await get.status(yardUser, one), 200);
      assert.equal(await get.status(yardUser, two), 404, "processo de outro pátio");
      assert.equal(await get.status(a.userId, beforeB.processes[0]!.id), 404, "processo de outra organização");
    } finally {
      await b.close();
      await a.close();
    }
  });

  test("carga: vistoria de excluido nao vira pendencia", async () => {
    const world = await createWorld("t21");
    try {
      const rows = [
        vehicle("1", { ve_apagado: "S", ve_veic_placa: "ABC1234" }), vehicle("2", { ve_veic_placa: "ABC1234" }), vehicle("3", { ve_confirmado: "N" }),
      ];
      await world.archive(rows);
      await world.project({ excludedSignals: signalsOf(rows) });
      const definition = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((item) => item.vehicleInspectionType === "CAR")!;
      await world.db.checklistTemplate.create({ data: {
        tenant_id: world.tenantId, name: definition.name, type: "custom", status: "published", version: 1,
        schema: { kind: "yard_inspection", vehicleInspectionType: "CAR" },
      } });
      const spec = LEGACY_M02_TABLE_SPECS.find((item) => item.name === "vistoriacarro")!;
      const inspection = (key: string, vehicleKey: string, extra: Row = {}): Row => ({
        ...Object.fromEntries(spec.columns.map((column) => [column, null])),
        [spec.keyColumn]: key, [spec.vehicleColumn]: vehicleKey, [spec.directionColumn]: "E", [spec.dateColumn]: "2026-03-10",
        ...(spec.timeColumn === null ? {} : { [spec.timeColumn]: "14:30" }), ...extra,
      });
      const input = {
        sourceSystem: SOURCE_SYSTEM, importBatchId: world.batchId, snapshotDate: CUTOVER,
        // 11 e 12: do excluído (a 12 ainda com data impossível); 13: do válido; 14: do que está em espera.
        tables: [{ name: "vistoriacarro", rows: [inspection("11", "1"), inspection("12", "1", { [spec.dateColumn]: "2026-02-30" }), inspection("13", "2"), inspection("14", "3")] }],
      };
      const before = await world.db.legacyImportIssue.count({ where: { tenant_id: world.tenantId } });
      for (const pass of ["primeira", "repetida"]) {
        const counters = await applyLegacyM02Inspections(world.role.client as PrismaClient, world.tenantId, input);
        assert.deepEqual(counters, { total: 4, projected: 1, held: 1, excluded: 2 }, pass);
        const issues = await world.db.legacyImportIssue.findMany({ where: { tenant_id: world.tenantId, source_table: "vistoriacarro" } });
        assert.deepEqual(issues.map((issue) => issue.issue_code), ["ORPHAN_PARENT"], "só a vistoria do veículo em espera");
      }
      assert.equal(await world.db.legacyImportIssue.count({ where: { tenant_id: world.tenantId } }), before + 1);
      assert.equal(await world.db.historicalRecord.count({ where: { tenant_id: world.tenantId, source_table: "vistoriacarro" } }), 4, "as quatro estão no arquivo");
    } finally {
      await world.close();
    }
  });
}

function signalsOf(vehicles: readonly Row[], tables: Partial<projection.M01ExcludedSignalTables> = {}) {
  return projection.collectM01ExcludedSignals({
    vehicles, receivables: [], currentAccount: [], fiscalDocuments: [], vehicleItems: [], inspections: [], ...tables,
  });
}

/** Rota real de processos, com o repositório no papel sem bypass. Devolve os ids achados pela busca. */
async function serveProcesses(t: TestContext, world: World, scopes: Readonly<Record<string, readonly Row[]>>) {
  process.env.LOG_LEVEL ??= "silent";
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
  const express = (await import("express")).default;
  const scopeReader = { listByUserForTenant: async (user: string, tenantId: string) => (tenantId === world.tenantId ? scopes[user] ?? [] : []) };
  const service = new ImpoundService(new RlsPrismaImpoundRepository(world.role.client as PrismaClient), undefined, scopeReader as never);
  const app = express();
  app.use("/api/v1", createImpoundRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes`;
  const request = (userId: string, path: string) => fetch(`${base}${path}`, {
    headers: { "x-tenant-id": world.tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": "impound:read" },
  });
  const get = async (userId: string, search: string): Promise<string[]> => {
    const response = await request(userId, `?search=${encodeURIComponent(search)}`);
    const body = (await response.json()) as { data?: { id: string }[]; items?: { id: string }[] };
    assert.equal(response.status, 200, JSON.stringify(body));
    return (body.data ?? body.items!).map((item) => item.id);
  };
  return Object.assign(get, {
    status: async (userId: string, id: string) => {
      const response = await request(userId, `/${id}`);
      await response.text();
      return response.status;
    },
  });
}

async function createWorld(label: string) {
  const db = createPrismaClient(connectionString!);
  const suffix = `carga-${label}-${randomUUID().slice(0, 8)}`;
  const org = await createOrgWithUser(db, { name: suffix, slug: suffix, email: `${suffix}@example.invalid`, password: "Senha-Carga-123!" });
  const tenantId = org.tenantId;
  await db.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  await db.userAccessScope.create({ data: { tenant_id: tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
  const branch = await db.branch.create({ data: { tenant_id: tenantId, name: `Filial ${suffix}`, code: suffix } });
  const yard = (name: string) => db.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: `${name} ${suffix}`, address: "Endereço de teste" } });
  const [yard1, yard2] = [await yard("Pátio 1"), await yard("Pátio 2")];
  const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
  const role = await createEphemeralRole(db, connectionString!);
  const repository = new PrismaLegacyImportRepository(role.client as PrismaClient, undefined, undefined, undefined, applyLegacySaleTx);
  const newBatch = async () => {
    const created = await db.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: suffix, extractor_version: "v1", transformer_version: "v1", dictionary_version: "v1", scope: "archive",
      source_organization_map_version: "mapa-v1", operator_id: org.userId,
    } });
    return { id: created.id };
  };
  const batch = await newBatch();
  const actor: AuthenticatedActor = { tenantId, userId: org.userId, email: `${suffix}@example.invalid`, roles: ["tenant_admin"], authType: "jwt" };
  const accessScopeReader = {
    listByUserForTenant: (userId: string, tenant: string) => db.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenant } }),
  };
  const additionalRows = (rows: readonly Row[] = [{ vea_id: "999999", vea_id_veic: "999999", vea_empresa: "E1" }]) =>
    rows.map((row) => ({ ...Object.fromEntries(ADDITIONAL_COLUMNS.map((column) => [column, ""])), vea_comprador_nome: "Pessoa Ficticia", vea_comprador_cpfcnpj: "52998224725", ...row }));
  const source = {
    statusMap: STATUS_MAP,
    yardMap: new Map([["P1", yard1.id], ["P2", yard2.id]]),
    testYardKeys: new Set<string>(),
    branchMap: new Map([["E1", branch.id]]),
    profileByYardMap: new Map([["P1", profile.id], ["P2", profile.id]]),
    originAuthorityMap: new Map([["O1", "Órgão de teste"]]),
  };
  type Signals = Pick<LegacyM01ProjectionSource, "excludedSignals">;
  const where = { tenant_id: tenantId };
  return {
    db, role, tenantId, userId: org.userId, yardId: yard1.id, profileId: profile.id, batch, batchId: batch.id, newBatch,
    /** M08 de verdade: grava o arquivo `veiculos@2` e as pessoas. */
    async archive(rows: readonly Row[], target: { readonly id: string } = batch, additional?: readonly Row[]) {
      return applyLegacyM08People({
        sourceSystem: SOURCE_SYSTEM, importBatchId: target.id, inventory: M08_INVENTORY, sourceOrganizationMap: { E1: branch.id }, rows: { veiculos: rows, veiculos_adicional: additionalRows(additional) },
        target: await createPrismaM08PeopleTarget(role.client as PrismaClient, { actor, importBatchId: target.id, accessScopeReader }),
      });
    },
    async project(signals: Signals, target: { readonly id: string } = batch, client = role.client as PrismaClient) {
      const lease = await repository.acquireLeaseForBatch(tenantId, target.id);
      try {
        return await applyLegacyM01Projection(client, tenantId, { ...source, ...signals, sourceSystem: SOURCE_SYSTEM, importBatchId: target.id, cutoverDate: CUTOVER }, lease, applyLegacySaleTx);
      } finally {
        await db.legacyImportTenantLease.deleteMany({ where });
      }
    },
    /** Executor real, com as 27 tabelas do M14 vazias. */
    async run(options: Signals & { readonly existingBatchId?: string; readonly rows: readonly Row[] }) {
      const columns = compileLegacyColumnPlan(csv("inventario-esquema-m14.csv").map((fields) => ({ itemId: fields[0]!, description: fields[3]!, usage: fields[5]! })));
      const names = [...new Set(columns.map((column) => column.table))];
      const input: RunLegacyImportInput = {
        sourceSnapshot: suffix, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
        tenantId, actorUserId: org.userId, sourceSystem: SOURCE_SYSTEM, columns, existingBatchId: options.existingBatchId,
        tables: names.map((name) => ({ name, keyColumns: [columns.find((column) => column.table === name)!.column], rows: [] })),
        manifest: Object.fromEntries(names.map((name) => [name, 0])),
        sourceOrganizationMapVersion: "mapa-v1", sourceOrganizationMap: { E1: branch.id },
        m01Projection: { ...source, excludedSignals: options.excludedSignals },
        m08People: { inventory: M08_INVENTORY, rows: { veiculos: options.rows, veiculos_adicional: additionalRows() } },
      };
      const service = new LegacyImportService(new LegacyImportBatchRunner(repository, () => CUTOVER));
      return service.run({
        tenantId, userId: org.userId, roles: ["tenant_admin"], permissions: ["legacy_import:run"], explicitPermissions: true,
      }, input);
    },
    async processByHand(data: Row = {}) {
      return db.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, yard_id: yard1.id, vehicle_unidentified: true, unidentified_reason: "fixture",
        status: "ACTIVE_CUSTODY", origin_authority: "fixture", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
        regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], ...data,
      } as never });
    },
    async processIdOf(sourceKey: string): Promise<string> {
      return (await db.legacyRecordMap.findFirstOrThrow({ where: { ...where, source_key: sourceKey, target_model: "ImpoundProcess" } })).target_id;
    },
    async snapshot() {
      const orderBy = { id: "asc" as const };
      return {
        processes: await db.impoundProcess.findMany({ where, orderBy }),
        maps: await db.legacyRecordMap.findMany({ where, orderBy }),
        records: await db.historicalRecord.findMany({ where, orderBy }),
        issues: await db.legacyImportIssue.findMany({ where, orderBy }),
        parties: await db.party.findMany({ where, orderBy }),
        charges: await db.processCharge.count({ where }),
      };
    },
    async close() {
      await role.drop();
      await db.legacyImportTenantLease.deleteMany({ where });
      await db.impoundProcessChecklistLink.deleteMany({ where });
      await db.legacyInspectionMap.deleteMany({ where });
      await db.checklistRunAnswer.deleteMany({ where });
      await db.checklistRun.deleteMany({ where });
      await db.checklistTemplateComponent.deleteMany({ where });
      await db.checklistTemplate.deleteMany({ where });
      await db.historicalLink.deleteMany({ where });
      await db.processPartyRole.deleteMany({ where });
      await db.partyDocument.deleteMany({ where });
      await db.partyContact.deleteMany({ where });
      await db.partyKind.deleteMany({ where });
      await db.legacyImportIssue.deleteMany({ where });
      await db.legacyRecordMap.deleteMany({ where });
      await db.historicalRecord.deleteMany({ where });
      await db.processLegalRestriction.deleteMany({ where });
      await db.legacyBilledPeriodCheck.deleteMany({ where });
      await db.impoundRelease.deleteMany({ where });
      await db.processCharge.deleteMany({ where });
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.custodyEvent.deleteMany({ where });
        await tx.auctionAttempt.deleteMany({ where });
      });
      await db.impoundProcess.deleteMany({ where });
      await db.legacyImportBatch.deleteMany({ where });
      await db.party.deleteMany({ where });
      await db.jurisdictionProfile.deleteMany({ where });
      await db.tariff.deleteMany({ where });
      await db.priceTable.deleteMany({ where });
      await db.serviceCatalog.deleteMany({ where });
      await db.yard.deleteMany({ where });
      await db.userAccessScope.deleteMany({ where });
      await db.$executeRawUnsafe("DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = $1::uuid", tenantId);
      await db.branch.deleteMany({ where });
      await cleanupIdentityFixture(db, [tenantId]);
      await db.$disconnect();
    },
  };
}
