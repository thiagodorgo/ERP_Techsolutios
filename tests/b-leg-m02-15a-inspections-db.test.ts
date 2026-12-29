// B-LEG-M02-15a — Arquivo 2 (Postgres 16, pela porta de produção): LegacyImportBatchRunner +
// PrismaLegacyImportRepository com papel efêmero NOSUPERUSER NOBYPASSRLS, as 27 tabelas do M14
// vazias e os 4 modelos de pátio semeados do catálogo exportado (E3.4).
// T-A12, T-A12s, T-A12t, T-A13, T-A14, T-A17v, T-A17r, T-A17c, T-A17p, T-A18, T-A19, T-04, T-06.
// Fixtures geradas do catálogo, sem dado de pessoa; snapshotDate fixo "2026-12-01"; sem relógio,
// sem skip, sem repetição por tentativa; o T-A17c estaciona a 1ª carga num portão do próprio teste,
// sem trava de banco (EM-959-TA17C).

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import {
  ensureLegacyYardChecklistV1Templates,
  LEGACY_YARD_BASELINE_SCHEMA_KIND,
} from "../src/modules/checklists/yard-checklist.legacy-baseline.js";
import type { YardVehicleInspectionType } from "../src/modules/checklists/yard-checklist.types.js";
import { RlsPrismaChecklistRepository } from "../src/modules/checklists/checklist-prisma.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import { loadLegacyCutover } from "../scripts/legacy-import/load.mjs";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { LEGACY_M02_SLICE_SIZE } from "../src/modules/legacy-import/importers/m02.import.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { LEGACY_M02_TABLE_SPECS } from "../src/modules/legacy-import/importers/m02.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LegacyImportInProgressError } from "../src/modules/legacy-import/legacy-import-lease.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const SNAPSHOT_DATE = "2026-12-01";
const SOURCE_SYSTEM = "legacy-synthetic";

if (!connectionString) {
  test("B-LEG-M02-15a · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    const all = h.tenantIds();
    await h.admin.impoundProcessChecklistLink.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistRunAnswer.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyInspectionMap.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistRun.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.cloudUsageEvent.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.auditLog.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistTemplateComponent.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistTemplate.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.impoundProcess.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.serviceCatalog.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.user.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: all } } });
    for (const role of h.roles) await role.drop();
    await h.admin.$disconnect();
  });

  // ── T-A12 — acervo íntegro + mapa para toda linha; 2026 → undetermined com run ──

  test("M02-M14 DB: vistoria sem patio comprovado fica no acervo e na espera no replay", async () => {
    const ctx = await prepare("m14-sem-patio");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);
    const row = fullRow("vistoriacarro", "999");
    const input = {
      sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.seedBatchId, snapshotDate: SNAPSHOT_DATE,
      requireProvenYard: true as const, tables: [{ name: "vistoriacarro", rows: [row] }],
    };
    for (const pass of [1, 2]) {
      const counts = await ctx.repo.projectM02Inspections(ctx.tenantId, input);
      assert.deepEqual(counts, { total: 1, projected: 0, held: 1, excluded: 0 }, `passada ${pass}`);
      const where = { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "999" };
      assert.equal(await ctx.admin.historicalRecord.count({ where }), 1);
      assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { ...where, run_id: null } }), 1);
      assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId, process_id: processId } }), 0);
      assert.equal(await ctx.admin.legacyImportIssue.count({
        where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", issue_code: "ORPHAN_PARENT" },
      }), 1);
    }
  });

  test("M02-M14 DB: entrada da virada preserva acervo e espera ao recusar vistorias ou mídia reduzidas", async () => {
    const ctx = await prepare("m14-integral");
    const tables = LEGACY_M02_TABLE_SPECS.map(({ name }) => ({
      name,
      rows: name === "vistoriacarro" ? [fullRow(name, "999")] : [],
    }));
    const { m02Projection, ...input } = m02Input(ctx.tenantId, tables);
    const manifest = Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length]));
    const actor = { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["tenant_admin"], permissions: ["legacy_import:run"] };
    const m02 = {
      tenantId: ctx.tenantId, sourceSnapshot: input.sourceSnapshot, snapshotDate: m02Projection.snapshotDate, tables, manifest,
      media: {
        pieces: [{
          sourceRef: "piece-1", sourceTable: "veiculos_fotos", sourceKey: "125", sourceColumn: "vef_foto",
          kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "unresolved" },
          eventAt: null, episode: { sourceKey: "p1", vehicleSourceKey: "125", enteredAt: null, exitedAt: null },
        }],
        copy: { async readPiece() { throw new Error("unresolved_media_must_stay_private"); } },
        objects: { async storeVerified() { throw new Error("unresolved_media_must_not_be_published"); } },
      },
    };
    const first = await loadLegacyCutover(ctx.role.client, actor, input, undefined, { m02 });
    assert.equal(first.state, "done");
    assert.equal(first.rows_read, 1n);
    assert.equal(first.rows_held, 1n);
    assert.deepEqual(first.checkpoint.m02Media, { total: 1, held: 1, stored: 0, absent: 0 });
    const resumed = { ...input, existingBatchId: first.id };
    await assert.rejects(
      loadLegacyCutover(ctx.role.client, actor, resumed, undefined, { m02: { ...m02, media: { ...m02.media, pieces: [] } } }),
      /legacy_import_checkpoint_identity_mismatch:m02_media_manifest/,
    );
    const emptyTables = tables.map(({ name }) => ({ name, rows: [] }));
    await assert.rejects(
      loadLegacyCutover(ctx.role.client, actor, resumed, undefined, {
        m02: { ...m02, tables: emptyTables, manifest: Object.fromEntries(emptyTables.map(({ name }) => [name, 0])) },
      }),
      { message: "legacy_import_checkpoint_identity_mismatch:m02_inspection_manifest" },
    );
    assert.deepEqual(await ctx.repo.findBatch(ctx.tenantId, first.id), first);
    const again = await loadLegacyCutover(ctx.role.client, actor, resumed, undefined, { m02 });
    assert.equal(again.id, first.id);
    assert.equal(again.rows_held, 1n);
    assert.deepEqual(again.checkpoint.m02Media, first.checkpoint.m02Media);
    assert.equal(await ctx.admin.historicalRecord.count({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "999" },
    }), 1);
    assert.equal(await ctx.admin.legacyImportIssue.count({
      where: { tenant_id: ctx.tenantId, import_batch_id: first.id, issue_code: "ORPHAN_PARENT" },
    }), 2);
  });

  test("B-LEG-M02-15a T-A12: toda linha das 6 tabelas vira 1 acervo com todas as colunas + 1 mapa; linha de 2026 fica undetermined com run", async () => {
    const ctx = await prepare("ta12");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const entries = LEGACY_M02_TABLE_SPECS.map((spec, index) => ({
      table: spec.name,
      row: fullRow(spec.name, String(index + 1)),
      expectedDate: "2023-04-10",
    }));
    entries.push({ table: "vistoriacarro", row: fullRow("vistoriacarro", "900", { vi_data: "2026-03-10" }), expectedDate: "2026-03-10" });
    const tables = entries.map((entry) => ({ name: entry.table, rows: [entry.row] }));

    const batch = await ctx.runner.run(m02Input(ctx.tenantId, tables));
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_read, 7n);
    assert.equal(batch.rows_written, 7n);
    assert.equal(batch.rows_held, 0n);

    for (const entry of entries) {
      const spec = SPEC_BY_TABLE.get(entry.table)!;
      const key = String(entry.row[spec.keyColumn]);
      const records = await ctx.admin.historicalRecord.findMany({
        where: { tenant_id: ctx.tenantId, source_table: entry.table, source_key: key },
      });
      assert.equal(records.length, 1, `1 acervo por origem ${entry.table}/${key}`);
      const record = records[0]!;
      const payload = record.payload as Record<string, unknown>;
      assert.deepEqual(Object.keys(payload).sort(), [...spec.columns].sort(), `payload de ${entry.table} tem exatamente as colunas do catálogo`);
      for (const column of spec.columns) {
        if (componentTypeOf(entry.table, column) === "signature") {
          assert.deepEqual(payload[column], { availability: "pending_ingestion" }, `${entry.table}.${column} vira marcador`);
        } else {
          assert.equal(payload[column], entry.row[column], `${entry.table}.${column} com o valor de origem`);
        }
      }
      assert.equal(record.payload_schema_version, `${entry.table}@1`);
      assert.equal(record.record_class, "historical");
      assert.equal(record.period_state, "historical");
      assert.equal(record.business_date?.toISOString().slice(0, 10), entry.expectedDate);
      assert.match(record.integrity_sha256!, /^[0-9a-f]{64}$/);

      const maps = await ctx.admin.legacyInspectionMap.findMany({
        where: { tenant_id: ctx.tenantId, source_table: entry.table, source_key: key },
      });
      assert.equal(maps.length, 1, `1 mapa por origem ${entry.table}/${key}`);
      assert.equal(maps[0]!.historical_record_id, record.id, "o mapa aponta para o acervo");
      assert.ok(maps[0]!.run_id, "linha válida com veículo resolvido tem run");
    }

    const futureMap = await ctx.admin.legacyInspectionMap.findFirst({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "900" },
    });
    assert.equal(futureMap!.epoch, "undetermined", "2026 em diante → undetermined");
    assert.ok(futureMap!.run_id, "a linha de 2026 tem run");
    assert.equal(futureMap!.vehicle_kind, "CAR");
    assert.equal(futureMap!.direction, "E");
  });

  // ── T-A12s — assinatura nunca vai ao acervo: marcador + anexo pendente ──

  test("B-LEG-M02-15a T-A12s: assinatura preenchida vira marcador no acervo e anexo pending_ingestion, sem o texto em tabela nenhuma", async () => {
    const ctx = await prepare("ta12s");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const row = validRow("vistoriacaminhao", "1", {
      vi_assinatura: SIGNATURE_BASE64,
      vi_assinatura_responsavel: SIGNATURE_BASE64,
      vi_ass_cliente: "",
      vi_painel: "S",
      vi_obs: "OBSERVACAO SINTETICA DO CAMINHAO",
    });
    const tables = [{ name: "vistoriacaminhao", rows: [row] }];

    const batch = await ctx.runner.run(m02Input(ctx.tenantId, tables));
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_read, 1n);
    assert.equal(batch.rows_written, 1n);
    assert.equal(batch.rows_held, 0n);

    const record = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacaminhao", source_key: "1" },
    });
    const payload = record.payload as Record<string, unknown>;
    assert.deepEqual(payload.vi_assinatura, { availability: "pending_ingestion" }, "assinatura preenchida vira marcador");
    assert.deepEqual(payload.vi_assinatura_responsavel, { availability: "pending_ingestion" });
    assert.equal(payload.vi_ass_cliente, null, "assinatura vazia fica null no acervo");

    const attachments = await ctx.admin.historicalAttachment.findMany({
      where: { tenant_id: ctx.tenantId, historical_record_id: record.id },
      orderBy: { source_column: "asc" },
    });
    assert.deepEqual(
      attachments.map((item) => item.source_column),
      ["vi_assinatura", "vi_assinatura_responsavel"],
      "1 anexo pendente por coluna de assinatura preenchida",
    );
    for (const attachment of attachments) {
      assert.equal(attachment.kind, "legacy_base64");
      assert.equal(attachment.status, "pending_ingestion");
      assert.equal(attachment.source_table, "vistoriacaminhao");
      assert.equal(attachment.storage_provider, null, "sem chave de armazenamento: os bytes são da 15b");
      assert.equal(attachment.storage_key, null);
      assert.equal(attachment.checksum_sha256, null, "sem hash de conteúdo");
      assert.equal(attachment.size_bytes, null);
      assert.equal(attachment.integrity_verified_at, null);
      assert.equal(attachment.content_check_approved_at, null);
    }

    const run = await ctx.admin.checklistRun.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    const answers = await ctx.admin.checklistRunAnswer.findMany({ where: { tenant_id: ctx.tenantId, run_id: run.id } });
    const issues = await ctx.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(JSON.stringify(payload).includes(SIGNATURE_BASE64), false, "o texto da assinatura não vai ao acervo");
    assert.equal(JSON.stringify(answers).includes(SIGNATURE_BASE64), false, "nem às respostas");
    assert.equal(JSON.stringify(issues).includes(SIGNATURE_BASE64), false, "nem às pendências");
    assert.equal(JSON.stringify(attachments).includes(SIGNATURE_BASE64), false, "nem ao anexo pendente");

    const truck = ctx.templates.get("TRUCK")!;
    const signatureComponentIds = [...truck.componentIdByKey.entries()]
      .filter(([key]) => componentTypeOf("vistoriacaminhao", key.slice("vistoriacaminhao.".length)) === "signature")
      .map(([, id]) => id);
    assert.ok(signatureComponentIds.length >= 3, "o modelo do caminhão tem componentes de assinatura");
    assert.equal(
      answers.some((answer) => signatureComponentIds.includes(answer.component_id)),
      false,
      "nenhuma resposta nasce para componente de assinatura",
    );
    assert.deepEqual(
      answers.map((answer) => answer.component_id).sort(),
      [truck.componentIdByKey.get("vistoriacaminhao.vi_painel")!, truck.componentIdByKey.get("vistoriacaminhao.vi_obs")!].sort(),
      "só as colunas de item e de texto preenchidas viram resposta",
    );

    const replay = await ctx.runner.run(m02Input(ctx.tenantId, tables));
    assert.equal(replay.state, "done");
    assert.equal(await ctx.admin.historicalAttachment.count({ where: { tenant_id: ctx.tenantId } }), 2, "repetir mantém 1 anexo por coluna");
  });

  // ── T-A12t — texto longo de observação chega inteiro ──

  test("B-LEG-M02-15a T-A12t: observação longa é gravada inteira no acervo e na resposta do componente", async () => {
    const ctx = await prepare("ta12t");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const text = "VEICULO COM AVARIA NA LATERAL DIREITA E RISCOS NO PARACHOQUE TRASEIRO SEM ESTEPE";
    const row = validRow("vistoriacarro", "1", { vi_obs: text });
    const batch = await ctx.runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [row] }]));
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_written, 1n);

    const record = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    assert.equal((record.payload as Record<string, unknown>).vi_obs, text, "o texto inteiro no acervo");

    const map = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const answer = await ctx.admin.checklistRunAnswer.findFirstOrThrow({
      where: {
        tenant_id: ctx.tenantId,
        run_id: map.run_id!,
        component_id: ctx.templates.get("CAR")!.componentIdByKey.get("vistoriacarro.vi_obs")!,
      },
    });
    assert.equal(answer.value as string, text, "o texto inteiro na resposta de vistoriacarro.vi_obs");
  });

  // ── T-A13 — linha em espera: acervo + mapa sem run + pendência review ──

  test("B-LEG-M02-15a T-A13: cada linha em espera ganha acervo, mapa sem run e pendência review com coluna:classe, sem texto livre", async () => {
    const ctx = await prepare("ta13");
    const processId = await seedProcess(ctx);
    const secondProcessId = await seedProcess(ctx, "segundo");
    await seedVehicleMap(ctx, "100", processId);
    await seedVehicleMap(ctx, "555", processId);
    await seedVehicleMap(ctx, "555", secondProcessId);

    const freeText = "TEXTO-LIVRE-XYZ";
    const rows = [
      validRow("vistoriacarro", "1", { vi_es: "", vi_obs: freeText }),
      validRow("vistoriacarro", "2", { vi_es: "M", vi_obs: freeText }),
      validRow("vistoriacarro", "3", { vi_km: "KMX", vi_obs: freeText }),
      validRow("vistoriacarro", "4", { vi_data: "31/02/2023", vi_obs: freeText }),
      validRow("vistoriacarro", "5", { vi_hora: "25:99", vi_obs: freeText }),
      validRow("vistoriacarro", "6", { vi_id_veic: "999", vi_obs: freeText }),
      validRow("vistoriacarro", "7", { vi_id_veic: "555", vi_obs: freeText }),
    ];
    const batch = await ctx.runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows }]));
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_read, 7n);
    assert.equal(batch.rows_written, 0n);
    assert.equal(batch.rows_held, 7n);

    const issues = await ctx.admin.legacyImportIssue.findMany({
      where: { tenant_id: ctx.tenantId, import_batch_id: batch.id },
    });
    assert.equal(issues.length, 7, "1 pendência por linha em espera");
    assert.ok(issues.every((issue) => issue.severity === "review"), "todas review");
    assert.ok(issues.every((issue) => issue.state === "open"), "todas abertas");
    const countByCode = (code: string): number => issues.filter((issue) => issue.issue_code === code).length;
    assert.equal(countByCode("UNKNOWN_CODE"), 3, "sentido vazio, sentido M e km inválido");
    assert.equal(countByCode("DATE_IMPOSSIBLE"), 2, "data impossível e hora inválida");
    assert.equal(countByCode("ORPHAN_PARENT"), 2, "veículo sem mapa e veículo com dois processos");
    for (const issue of issues) {
      assert.match(issue.reason!, /^[a-z0-9_]+:[a-z_]+(;[a-z0-9_]+:[a-z_]+)*$/, "o motivo cita coluna e classe");
      assert.equal(issue.reason!.includes(freeText), false, "o motivo não reproduz texto livre da linha");
      assert.equal(issue.source_table, "vistoriacarro");
    }

    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 0, "nenhuma run para linha em espera");
    assert.equal(await ctx.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }), 0);
    assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }), 0);
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 7, "acervo para toda linha");

    const maps = await ctx.admin.legacyInspectionMap.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(maps.length, 7, "1 mapa por origem");
    assert.ok(maps.every((map) => map.run_id === null), "mapa de linha em espera não tem run");
    assert.ok(maps.every((map) => map.historical_record_id !== null), "todo mapa aponta para o acervo");
    assert.ok(maps.every((map) => map.vehicle_kind === "CAR"));
    const directionByKey = new Map(maps.map((map) => [map.source_key, map.direction]));
    assert.equal(directionByKey.get("1"), null, "sentido vazio → direction nula");
    assert.equal(directionByKey.get("2"), null, "sentido fora do vocabulário → direction nula");
    for (const key of ["3", "4", "5", "6", "7"]) assert.equal(directionByKey.get(key), "E", `linha ${key} preserva o sentido`);
    const epochByKey = new Map(maps.map((map) => [map.source_key, map.epoch]));
    assert.equal(epochByKey.get("4"), "undetermined", "sem data válida, época undetermined");
    assert.equal(epochByKey.get("1"), "y2023", "data válida mesmo com a linha em espera");
    const recordByKey = await ctx.admin.historicalRecord.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(recordByKey.filter((record) => record.business_date === null).length, 1, "só a linha sem data válida fica sem business_date");
  });

  // ── T-A14 — run histórica: papel, instante, respostas, vínculo ──

  test("B-LEG-M02-15a T-A14: run completed com papel pelo sentido, instante pela régua do M01, 8 respostas no componente <tabela>.<coluna> e vínculo AUTO", async () => {
    const ctx = await prepare("ta14");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const carRow = validRow("vistoriacarro", "1", {
      vi_es: "E",
      vi_data: "10/04/2023",
      vi_hora: "14:30",
      vi_chave_ignicao: "S",
      vi_painel: "S",
      vi_tacografo: "A",
      vi_radio: "S",
      vi_auto_falante: "N",
      vi_km: "98765",
      vi_qntcombustivel: "3",
      vi_obs: "OBSERVACAO SINTETICA DO AUTOMOVEL",
    });
    const oldRow = validRow("vistoria", "2", {
      vev_es: "S",
      vev_data_vistoria: "10/04/2023",
      vev_obs: "OBSERVACAO SINTETICA DA EPOCA ANTIGA",
    });
    const batch = await ctx.runner.run(
      m02Input(ctx.tenantId, [
        { name: "vistoriacarro", rows: [carRow] },
        { name: "vistoria", rows: [oldRow] },
      ]),
    );
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_read, 2n);
    assert.equal(batch.rows_written, 2n);
    assert.equal(batch.rows_held, 0n);

    const components = ctx.templates.get("CAR")!.componentIdByKey;
    const carMap = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const carRun = await ctx.admin.checklistRun.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, id: carMap.run_id! } });
    assert.equal(carRun.role, "custody_yard", "sentido E → entrada no pátio");
    assert.equal(carRun.status, "completed", "run histórica nasce concluída");
    assert.equal(carRun.started_at.toISOString(), "2023-04-10T17:30:00.000Z", "10/04/2023 14:30 em São Paulo");
    assert.equal(carRun.completed_at.toISOString(), "2023-04-10T17:30:00.000Z");
    assert.equal(civilDateInSaoPaulo(carRun.started_at), "2023-04-10", "a data em São Paulo é a do legado");
    assert.equal(carRun.template_id, ctx.templates.get("CAR")!.id);
    assert.equal(carRun.related_entity_type, "impound_process");
    assert.equal(carRun.related_entity_id, processId);

    const carAnswers = await ctx.admin.checklistRunAnswer.findMany({ where: { tenant_id: ctx.tenantId, run_id: carRun.id } });
    const expectedKeys = [
      "vistoriacarro.vi_chave_ignicao",
      "vistoriacarro.vi_painel",
      "vistoriacarro.vi_tacografo",
      "vistoriacarro.vi_radio",
      "vistoriacarro.vi_auto_falante",
      "vistoriacarro.vi_km",
      "vistoriacarro.vi_qntcombustivel",
      "vistoriacarro.vi_obs",
    ];
    assert.equal(carAnswers.length, expectedKeys.length, "5 itens S/N/A + km + combustível + observação");
    const valueByComponent = new Map(carAnswers.map((answer) => [answer.component_id, answer.value]));
    assert.deepEqual(
      [...valueByComponent.keys()].sort(),
      expectedKeys.map((key) => components.get(key)!).sort(),
      "cada resposta no componente <tabela>.<coluna>",
    );
    assert.equal(valueByComponent.get(components.get("vistoriacarro.vi_painel")!), "S");
    assert.equal(valueByComponent.get(components.get("vistoriacarro.vi_tacografo")!), "A");
    assert.equal(valueByComponent.get(components.get("vistoriacarro.vi_auto_falante")!), "N");
    assert.equal(valueByComponent.get(components.get("vistoriacarro.vi_km")!), "98765");
    assert.equal(valueByComponent.get(components.get("vistoriacarro.vi_qntcombustivel")!), "3");
    assert.equal(valueByComponent.get(components.get("vistoriacarro.vi_obs")!), "OBSERVACAO SINTETICA DO AUTOMOVEL");
    for (const answer of carAnswers) {
      const metadata = answer.metadata as Record<string, unknown>;
      assert.equal(metadata.source, "legacy_import");
      assert.equal(metadata.source_table, "vistoriacarro");
      assert.equal(metadata.source_key, "1");
      assert.equal(metadata.epoch, "y2023");
    }

    const oldMap = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoria", source_key: "2" },
    });
    const oldRun = await ctx.admin.checklistRun.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, id: oldMap.run_id! } });
    assert.equal(oldRun.role, "custody_exit", "sentido S → saída do pátio");
    assert.equal(oldRun.started_at.toISOString(), "2023-04-10T03:00:00.000Z", "sem hora → início do dia em São Paulo");
    assert.equal(oldRun.completed_at.toISOString(), "2023-04-10T03:00:00.000Z");
    assert.equal(civilDateInSaoPaulo(oldRun.started_at), "2023-04-10");
    const oldAnswers = await ctx.admin.checklistRunAnswer.findMany({ where: { tenant_id: ctx.tenantId, run_id: oldRun.id } });
    assert.equal(oldAnswers.length, 1, "1 resposta pela única coluna de texto preenchida");
    assert.equal(oldAnswers[0]!.component_id, components.get("vistoria.vev_obs")!);
    assert.equal(oldAnswers[0]!.value as string, "OBSERVACAO SINTETICA DA EPOCA ANTIGA");

    const links = await ctx.admin.impoundProcessChecklistLink.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(links.length, 2, "1 vínculo por run");
    assert.ok(links.every((link) => link.link_source === "AUTO" && link.process_id === processId), "vínculo AUTO com o processo resolvido");
    assert.deepEqual(
      links.map((link) => link.checklist_run_id).sort(),
      [carRun.id, oldRun.id].sort(),
    );

    // A FORMA do value é a que o serviço vivo grava: o teste cria uma run pelo serviço e compara.
    // O serviço vivo grava na cópia corrente; a importação, na versão 1 do legado. Compara-se pela CHAVE.
    const liveComponents = ctx.currentTemplates.get("CAR")!.componentIdByKey;
    const service = new ChecklistService(new RlsPrismaChecklistRepository(ctx.role.client));
    const liveRun = await service.createRun(
      { tenantId: ctx.tenantId, userId: ctx.userId, permissions: ["checklist_runs:create"] },
      {
        checklistId: ctx.currentTemplates.get("CAR")!.id,
        answers: [
          { componentId: liveComponents.get("vistoriacarro.vi_painel")!, value: "S", metadata: {} },
          { componentId: liveComponents.get("vistoriacarro.vi_obs")!, value: "TEXTO DO SERVICO VIVO", metadata: {} },
        ],
      },
    );
    const liveAnswers = await ctx.admin.checklistRunAnswer.findMany({ where: { tenant_id: ctx.tenantId, run_id: liveRun.id } });
    assert.equal(liveAnswers.length, 2, "o serviço vivo gravou as duas respostas");
    const liveByComponent = new Map(liveAnswers.map((answer) => [answer.component_id, answer.value]));
    for (const key of ["vistoriacarro.vi_painel", "vistoriacarro.vi_obs"]) {
      const live = liveByComponent.get(liveComponents.get(key)!);
      const legacy = valueByComponent.get(components.get(key)!);
      assert.equal(typeof legacy, typeof live, `${key}: a forma do value é a mesma do serviço vivo`);
      assert.equal(typeof legacy, "string", `${key}: letra/texto puro, sem invólucro`);
    }
    assert.equal(liveByComponent.get(liveComponents.get("vistoriacarro.vi_painel")!), "S");
    assert.equal(liveByComponent.get(liveComponents.get("vistoriacarro.vi_obs")!), "TEXTO DO SERVICO VIVO");
  });

  // ── T-A17v — volume: as 3.002 linhas do §2 pelo runner real, em fatias ──

  test(
    "B-LEG-M02-15a T-A17v: 3.002 linhas com as colunas do catálogo preenchidas passam pelo runner real e fecham total = projected + held",
    { timeout: 900_000 },
    async () => {
      const ctx = await prepare("ta17v");
      const processId = await seedProcess(ctx);
      await seedVehicleMap(ctx, "100", processId);

      const countsByTable: Record<string, number> = {
        vistoria: 20,
        vistoria1: 735,
        vistoriacarro: 1129,
        vistoriamoto: 554,
        vistoriacaminhao: 254,
        vistoriareboque: 310,
      };
      let sequence = 0;
      const tables = LEGACY_M02_TABLE_SPECS.map((spec) => ({
        name: spec.name,
        rows: Array.from({ length: countsByTable[spec.name]! }, () => fullRow(spec.name, String((sequence += 1)))),
      }));
      assert.equal(
        tables.reduce((sum, table) => sum + table.rows.length, 0),
        3002,
        "as contagens por tabela do §2 somam 3.002",
      );

      const batch = await ctx.runner.run(m02Input(ctx.tenantId, tables));
      assert.equal(batch.state, "done");
      assert.equal(batch.rows_read, 3002n);
      assert.equal(batch.rows_written, 3002n);
      assert.equal(batch.rows_held, 0n);
      assert.deepEqual(batch.checkpoint, {
        nextTableIndex: 27,
        lastTable: "webhook",
        complete: true,
        m02: { total: 3002, projected: 3002, held: 0 },
      });

      assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 3002, "3.002 acervos");
      assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), 3002, "3.002 mapas");
      assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 3002, "3.002 runs históricas");
      const grouped = await ctx.admin.legacyInspectionMap.groupBy({
        by: ["source_table"],
        where: { tenant_id: ctx.tenantId },
        _count: { _all: true },
      });
      assert.deepEqual(
        Object.fromEntries(grouped.map((row) => [row.source_table, row._count._all])),
        countsByTable,
        "a projeção fecha por tabela",
      );
    },
  );

  // ── T-A17r — replay em lote novo e retomada do mesmo lote ──

  test("B-LEG-M02-15a T-A17r: repetir em lote novo preserva ids e recebe a linha nova; retomar o mesmo lote não dobra contador", async () => {
    const ctx = await prepare("ta17r");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const r1 = validRow("vistoriacarro", "1", { vi_obs: "OBSERVACAO SINTETICA R1" });
    const r2 = validRow("vistoriacarro", "2", { vi_es: "", vi_obs: "OBSERVACAO SINTETICA R2" });
    const first = await ctx.runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [r1] }]));
    assert.equal(first.state, "done");
    assert.equal(first.rows_read, 1n);
    assert.equal(first.rows_written, 1n);

    const recordBefore = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const mapBefore = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const issuesBefore = await ctx.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId } });
    const r1Ref = legacyIssueKeyRef(SOURCE_SYSTEM, "vistoriacarro", "1");
    assert.equal(issuesBefore.filter((issue) => issue.source_key_ref === r1Ref).length, 0, "R1 válida nasce sem pendência");

    const second = await ctx.runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [r1, r2] }]));
    assert.equal(second.state, "done");
    assert.equal(second.rows_read, 2n, "o lote novo descreve o estado: 2 origens");
    assert.equal(second.rows_written, 1n, "R1 continua projetada; R2 entra em espera");
    assert.equal(second.rows_held, 1n);

    const recordAfter = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const mapAfter = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    assert.equal(recordAfter.id, recordBefore.id, "R1 mantém o mesmo acervo");
    assert.equal(recordAfter.integrity_sha256, recordBefore.integrity_sha256);
    assert.equal(mapAfter.id, mapBefore.id, "R1 mantém o mesmo mapa");
    assert.equal(mapAfter.run_id, mapBefore.run_id, "R1 mantém a mesma run");
    const issuesAfter = await ctx.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(issuesAfter.filter((issue) => issue.source_key_ref === r1Ref).length, 0, "as pendências de R1 não mudam");
    assert.equal(issuesAfter.length, 1, "R2 entra com a própria pendência");
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 2);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 1);

    const resumed = await ctx.runner.run({
      ...m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [r1, r2] }]),
      existingBatchId: second.id,
    });
    assert.equal(resumed.state, "done");
    assert.equal(resumed.rows_read, second.rows_read, "retomar o mesmo lote não dobra rows_read");
    assert.equal(resumed.rows_written, second.rows_written);
    assert.equal(resumed.rows_held, second.rows_held);
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 2, "nada duplica");
    assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), 2);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 1);
  });

  // ── T-A17c — 2ª carga da mesma organização recusada pela lease (EM-959-TA17C; sem trava de banco) ──

  test(
    "B-LEG-M02-15a T-A17c: segunda carga da mesma organização é recusada pela lease e a seguinte converge para 1 acervo, 1 mapa e 1 run por origem",
    { timeout: 180_000 },
    async () => {
      const ctx = await prepare("ta17c");
      const processId = await seedProcess(ctx);
      await seedVehicleMap(ctx, "100", processId);

      const rows = Array.from({ length: 30 }, (_unused, index) =>
        validRow("vistoriacarro", String(index + 1), { vi_obs: `OBSERVACAO SINTETICA ${index + 1}` }),
      );
      const tables = [{ name: "vistoriacarro", rows }];

      const roleOne = await ctx.newRole();
      const roleTwo = await ctx.newRole();

      // Portão do PRÓPRIO teste, antes do método real: nenhuma transação aberta nem linha travada
      // enquanto a 1ª carga está parada (depois do commitTable, com a lease vigente).
      let reachedResolve!: () => void;
      const reached = new Promise<void>((resolve) => { reachedResolve = resolve; });
      let gateResolve!: () => void;
      const gate = new Promise<void>((resolve) => { gateResolve = resolve; });
      class GatedRepo extends PrismaLegacyImportRepository {
        override async projectM02Inspections(...args: Parameters<PrismaLegacyImportRepository["projectM02Inspections"]>) {
          reachedResolve();
          await gate;
          return super.projectM02Inspections(...args);
        }
      }
      const runnerOne = new LegacyImportBatchRunner(new GatedRepo(roleOne.client));
      const runnerTwo = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(roleTwo.client));

      // Lotes da carga (o lote-semente do arnês fica de fora da contagem).
      const loadBatches = () =>
        ctx.admin.legacyImportBatch.findMany({ where: { tenant_id: ctx.tenantId, id: { not: ctx.seedBatchId } } });
      const readLease = () =>
        ctx.admin.$queryRaw<Array<{ import_batch_id: string; owner_token: string; generation: bigint; vigente: boolean }>>`
          SELECT import_batch_id::text AS import_batch_id, owner_token::text AS owner_token, generation,
                 (expires_at > clock_timestamp()) AS vigente
            FROM legacy_import_tenant_leases
           WHERE tenant_id = ${ctx.tenantId}::uuid
        `;
      const snapshot = async () => ({
        batches: (await loadBatches()).length,
        historicalRecord: await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }),
        legacyInspectionMap: await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }),
        checklistRun: await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }),
        impoundProcessChecklistLink: await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }),
        checklistRunAnswer: await ctx.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }),
        legacyImportIssue: await ctx.admin.legacyImportIssue.count({ where: { tenant_id: ctx.tenantId } }),
        leases: (await readLease()).length,
      });

      const firstRun = runnerOne.run(m02Input(ctx.tenantId, tables));
      firstRun.catch(() => undefined);
      try {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          reached,
          new Promise<never>((_resolve, reject) => {
            deadline = setTimeout(() => reject(new Error("a 1ª carga não chegou ao M02")), 60_000);
          }),
        ]).finally(() => clearTimeout(deadline));

        // A lease é a causa: 1 linha, do lote da 1ª carga, geração 1, vigente pelo relógio do banco.
        const [batchOne, ...otherBatches] = await loadBatches();
        assert.ok(batchOne, "o lote da 1ª carga existe");
        assert.equal(otherBatches.length, 0, "só o lote da 1ª carga neste ponto");
        const leaseBefore = await readLease();
        assert.equal(leaseBefore.length, 1, "exatamente 1 lease da organização");
        assert.equal(leaseBefore[0]!.import_batch_id, batchOne.id, "a lease é do lote da 1ª carga");
        assert.equal(leaseBefore[0]!.generation, 1n);
        assert.equal(leaseBefore[0]!.vigente, true, "lease vigente por clock_timestamp()");
        const before = await snapshot();
        const batchOneBefore = {
          rows_read: batchOne.rows_read,
          rows_written: batchOne.rows_written,
          rows_held: batchOne.rows_held,
          state: batchOne.state,
          checkpoint: JSON.stringify(batchOne.checkpoint),
        };

        // A 2ª carga da mesma organização é recusada na aquisição, sem esperar.
        await assert.rejects(
          runnerTwo.run(m02Input(ctx.tenantId, tables)),
          (error: unknown) =>
            error instanceof LegacyImportInProgressError || (error as Error).name === "LegacyImportInProgressError",
        );

        // Nada gravado pela 2ª: contagens idênticas, lease com o mesmo dono e geração, lote 1 intacto.
        assert.deepEqual(await snapshot(), before, "a 2ª carga não grava nada");
        const leaseAfter = await readLease();
        assert.equal(leaseAfter.length, 1);
        assert.deepEqual(
          { batch: leaseAfter[0]!.import_batch_id, owner: leaseAfter[0]!.owner_token, generation: leaseAfter[0]!.generation },
          { batch: leaseBefore[0]!.import_batch_id, owner: leaseBefore[0]!.owner_token, generation: leaseBefore[0]!.generation },
          "a lease não troca de dono nem de geração",
        );
        const batchOneNow = await ctx.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batchOne.id } });
        assert.deepEqual(
          {
            rows_read: batchOneNow.rows_read,
            rows_written: batchOneNow.rows_written,
            rows_held: batchOneNow.rows_held,
            state: batchOneNow.state,
            checkpoint: JSON.stringify(batchOneNow.checkpoint),
          },
          batchOneBefore,
        );
      } finally {
        gateResolve();
      }

      const first = (await firstRun) as { state: string; rows_read: bigint; rows_written: bigint; rows_held: bigint };
      assert.equal(first.state, "done");
      assert.equal(first.rows_read, 30n);
      assert.equal(first.rows_written, 30n);
      assert.equal(first.rows_held, 0n);
      assert.equal((await readLease()).length, 0, "a lease foi liberada no fim da 1ª carga");

      // A carga seguinte (lote novo, mesma entrada) converge sem erro.
      const third = await ctx.runner.run(m02Input(ctx.tenantId, tables));
      assert.equal(third.state, "done");
      assert.equal(third.rows_read, 30n);
      assert.equal(third.rows_written, 30n);
      assert.equal(third.rows_held, 0n);
      assert.equal((await loadBatches()).length, 2, "lote 1 e lote 3; nenhum lote da 2ª carga");
      assert.equal((await readLease()).length, 0, "nenhuma lease restante");
      assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 30, "1 acervo por origem");
      const maps = await ctx.admin.legacyInspectionMap.findMany({ where: { tenant_id: ctx.tenantId } });
      assert.equal(maps.length, 30, "1 mapa por origem");
      assert.ok(maps.every((map) => map.run_id !== null), "nenhuma origem sem run");
      assert.equal(new Set(maps.map((map) => map.run_id)).size, 30, "nenhuma run repetida nem órfã");
      assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 30, "no máximo 1 run por origem");
      assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }), 30, "1 vínculo por run");
      assert.equal(await ctx.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }), 30, "1 resposta por linha: só a observação preenchida");
      assert.equal(await ctx.admin.legacyImportIssue.count({ where: { tenant_id: ctx.tenantId } }), 0, "nenhuma pendência");

      // Os contadores da terceira são os de uma execução sozinha da mesma entrada, em outra organização.
      const solo = await prepare("ta17c-solo");
      const soloProcessId = await seedProcess(solo);
      await seedVehicleMap(solo, "100", soloProcessId);
      const soloBatch = await solo.runner.run(m02Input(solo.tenantId, tables));
      assert.equal(soloBatch.state, "done");
      assert.equal(soloBatch.rows_read, third.rows_read, "contadores iguais aos da execução sozinha");
      assert.equal(soloBatch.rows_written, third.rows_written);
      assert.equal(soloBatch.rows_held, third.rows_held);
    },
  );

  // ── T-A17p — linha em espera que passa a projetada quando o veículo aparece ──

  test("B-LEG-M02-15a T-A17p: mapa semeado depois faz a linha em espera ganhar run no mesmo mapa, sem duplicar acervo", async () => {
    const ctx = await prepare("ta17p");
    const row = validRow("vistoriacarro", "1", { vi_obs: "OBSERVACAO SINTETICA" });
    const tables = [{ name: "vistoriacarro", rows: [row] }];

    const first = await ctx.runner.run(m02Input(ctx.tenantId, tables));
    assert.equal(first.state, "done");
    assert.equal(first.rows_read, 1n);
    assert.equal(first.rows_written, 0n);
    assert.equal(first.rows_held, 1n, "veículo sem mapa → linha em espera");
    const mapBefore = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const recordBefore = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    assert.equal(mapBefore.run_id, null);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 0);
    const issueBefore = await ctx.admin.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: ctx.tenantId } });
    assert.equal(issueBefore.issue_code, "ORPHAN_PARENT");
    assert.match(issueBefore.reason!, /^vi_id_veic:no_unique_destination$/);

    // A 15a não cria processo nem mapa de veículo: o teste semeia, como a virada fará.
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const second = await ctx.runner.run(m02Input(ctx.tenantId, tables));
    assert.equal(second.state, "done");
    assert.equal(second.rows_read, 1n);
    assert.equal(second.rows_written, 1n, "a linha passa a projetada");
    assert.equal(second.rows_held, 0n);

    const mapAfter = await ctx.admin.legacyInspectionMap.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    const recordAfter = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    assert.equal(mapAfter.id, mapBefore.id, "o mapa é o mesmo, só o run_id foi preenchido");
    assert.ok(mapAfter.run_id, "run_id preenchido");
    assert.equal(recordAfter.id, recordBefore.id, "1 acervo só");
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 1);
    assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), 1);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 1, "run criada");
    assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }), 1);

    const issuesAfter = await ctx.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(issuesAfter.length, 1, "a pendência antiga continua lá para fechamento humano");
    assert.equal(issuesAfter[0]!.id, issueBefore.id);
    assert.equal(issuesAfter[0]!.state, "open");
  });

  // ── T-A18 — origem divergente falha fechado (E3.2-D3) ──

  test("B-LEG-M02-15a T-A18: conteúdo divergente na mesma origem falha fechado, sem sobrescrever o acervo e sem gravar a linha nova", async () => {
    const ctx = await prepare("ta18");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const original = validRow("vistoriacarro", "1", { vi_obs: "ORIGINAL" });
    const first = await ctx.runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [original] }]));
    assert.equal(first.state, "done");
    const recordBefore = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });

    const divergent = validRow("vistoriacarro", "1", { vi_obs: "DIVERGENTE" });
    const fresh = validRow("vistoriacarro", "2", { vi_obs: "LINHA NOVA DA MESMA FATIA" });
    const identityMismatch = (error: unknown): boolean => {
      const message = (error as Error).message;
      assert.match(message, /legacy_import_checkpoint_identity_mismatch/, "o erro nomeia a identidade divergente");
      assert.match(message, /source_record_changed:vistoriacarro:1/, "e a origem que divergiu");
      return true;
    };

    await assert.rejects(ctx.runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [divergent, fresh] }])), identityMismatch);

    const recordAfter = await ctx.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" },
    });
    assert.equal(recordAfter.id, recordBefore.id, "o acervo é o mesmo");
    assert.equal((recordAfter.payload as Record<string, unknown>).vi_obs, "ORIGINAL", "o payload antigo permanece");
    assert.equal(recordAfter.integrity_sha256, recordBefore.integrity_sha256, "o hash antigo permanece");
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 1, "a linha nova da fatia não foi gravada");
    assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), 1);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 1, "nenhuma run nova");

    const failedBatches = await ctx.admin.legacyImportBatch.findMany({
      where: { tenant_id: ctx.tenantId, id: { notIn: [ctx.seedBatchId, first.id] } },
    });
    assert.equal(failedBatches.length, 1, "o lote da execução divergente");
    assert.notEqual(failedBatches[0]!.state, "done", "o lote não fecha done");

    // Variante: mesma tabela e chave, outro sistema de origem → o mesmo erro.
    await assert.rejects(
      ctx.runner.run({ ...m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows: [original] }]), sourceSystem: "legacy-synthetic-2" }),
      identityMismatch,
    );
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 1, "nada mudou com a variante");
    assert.equal(
      (await ctx.admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" } })).source_system,
      SOURCE_SYSTEM,
      "o sistema de origem gravado continua o primeiro",
    );
  });

  // ── T-A19 — modelos de pátio conferidos antes de qualquer escrita ──

  test("B-LEG-M02-15a T-A19: modelo ausente ou ambíguo falha fechado sem escrever nada; tipo não usado na entrada não é exigido", async () => {
    const rows = Array.from({ length: 60 }, (_unused, index) => validRow("vistoriacarro", String(index + 1)));

    const missing = await prepare("ta19-missing", { skipTypes: ["CAR"] });
    await assert.rejects(
      missing.runner.run(m02Input(missing.tenantId, [{ name: "vistoriacarro", rows }])),
      /legacy_m02_yard_template_missing:CAR/,
    );
    assert.equal(await missing.admin.historicalRecord.count({ where: { tenant_id: missing.tenantId } }), 0, "0 acervo");
    assert.equal(await missing.admin.legacyInspectionMap.count({ where: { tenant_id: missing.tenantId } }), 0, "0 mapa");
    assert.equal(await missing.admin.legacyImportIssue.count({ where: { tenant_id: missing.tenantId } }), 0, "0 pendência");
    assert.equal(await missing.admin.checklistRun.count({ where: { tenant_id: missing.tenantId } }), 0, "0 run");

    const ambiguous = await prepare("ta19-ambiguous", { duplicateTypes: ["CAR"] });
    await assert.rejects(
      ambiguous.runner.run(m02Input(ambiguous.tenantId, [{ name: "vistoriacarro", rows: [validRow("vistoriacarro", "1")] }])),
      /legacy_m02_yard_template_ambiguous:CAR/,
    );
    assert.equal(await ambiguous.admin.historicalRecord.count({ where: { tenant_id: ambiguous.tenantId } }), 0, "0 acervo");
    assert.equal(await ambiguous.admin.legacyInspectionMap.count({ where: { tenant_id: ambiguous.tenantId } }), 0, "0 mapa");
    assert.equal(await ambiguous.admin.legacyImportIssue.count({ where: { tenant_id: ambiguous.tenantId } }), 0, "0 pendência");

    const withoutTrailer = await prepare("ta19-trailer", { skipTypes: ["TRAILER"] });
    const processId = await seedProcess(withoutTrailer);
    await seedVehicleMap(withoutTrailer, "100", processId);
    const batch = await withoutTrailer.runner.run(
      m02Input(withoutTrailer.tenantId, [{ name: "vistoriacarro", rows: [validRow("vistoriacarro", "1")] }]),
    );
    assert.equal(batch.state, "done", "entrada sem reboque não exige o modelo de reboque");
    assert.equal(batch.rows_written, 1n);
  });

  // ── T-04 [N] — falha forçada na última resposta: a transação recua inteira ──

  test("B-LEG-M02-15a T-04 [N]: falha forçada na última resposta não deixa run, resposta, mapa nem acervo parcial", async () => {
    const ctx = await prepare("t04n");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    const rows = [
      validRow("vistoriacarro", "1", { vi_obs: "OBSERVACAO SINTETICA 1" }),
      validRow("vistoriacarro", "2", { vi_obs: "MARCADOR-T04 OBSERVACAO DA ULTIMA LINHA" }),
    ];
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(injectAnswerFailure(ctx.role.client, "MARCADOR-T04")));
    await assert.rejects(runner.run(m02Input(ctx.tenantId, [{ name: "vistoriacarro", rows }])), /falha-injetada-t04/);

    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 run");
    assert.equal(await ctx.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 resposta");
    assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 vínculo");
    assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 mapa");
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 acervo");
    assert.equal(await ctx.admin.legacyImportIssue.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 pendência");
  });

  // ── T-04 [L] — 60 linhas: a fatia da falha recua inteira, a anterior permanece ──

  test("B-LEG-M02-15a T-04 [L]: em 60 linhas a falha na última resposta recua só a segunda fatia e a repetição leva às 60", async () => {
    const ctx = await prepare("t04l");
    const processId = await seedProcess(ctx);
    await seedVehicleMap(ctx, "100", processId);

    assert.equal(LEGACY_M02_SLICE_SIZE, 50, "a fatia do D8 é de 50 linhas de origem");
    const total = LEGACY_M02_SLICE_SIZE + 10;
    const rows = Array.from({ length: total }, (_unused, index) =>
      validRow("vistoriacarro", String(index + 1), {
        vi_obs:
          index === total - 1
            ? "MARCADOR-T04-60 ULTIMA LINHA DA SEGUNDA FATIA"
            : `OBSERVACAO SINTETICA ${index + 1}`,
      }),
    );
    const tables = [{ name: "vistoriacarro", rows }];
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(injectAnswerFailure(ctx.role.client, "MARCADOR-T04")));
    await assert.rejects(runner.run(m02Input(ctx.tenantId, tables)), /falha-injetada-t04/);

    const secondSliceKeys = Array.from({ length: 10 }, (_unused, index) => String(LEGACY_M02_SLICE_SIZE + index + 1));
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), LEGACY_M02_SLICE_SIZE, "a primeira fatia permanece");
    assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), LEGACY_M02_SLICE_SIZE);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), LEGACY_M02_SLICE_SIZE);
    assert.equal(await ctx.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }), LEGACY_M02_SLICE_SIZE);
    assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }), LEGACY_M02_SLICE_SIZE);
    assert.equal(
      await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId, source_key: { in: secondSliceKeys } } }),
      0,
      "0 acervo da segunda fatia",
    );
    assert.equal(
      await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId, source_key: { in: secondSliceKeys } } }),
      0,
      "0 mapa da segunda fatia",
    );
    assert.equal(await ctx.admin.legacyImportIssue.count({ where: { tenant_id: ctx.tenantId } }), 0, "0 pendência da segunda fatia");

    const replay = await ctx.runner.run(m02Input(ctx.tenantId, tables));
    assert.equal(replay.state, "done");
    assert.equal(replay.rows_read, BigInt(total));
    assert.equal(replay.rows_written, BigInt(total));
    assert.equal(replay.rows_held, 0n);
    assert.equal(await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } }), total, "repetir sem a injeção leva às 60");
    assert.equal(await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), total);
    assert.equal(await ctx.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), total);
    assert.equal(await ctx.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }), total);
    assert.equal(await ctx.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctx.tenantId } }), total);
  });

  // ── T-06 [N] — postura do papel e isolamento sob RLS forçado ──

  test("B-LEG-M02-15a T-06 [N]: papel NOSUPERUSER NOBYPASSRLS lê só o contexto da organização e não escreve fora dele", async () => {
    const ctxA = await prepare("t06a");
    const ctxB = await prepare("t06b");
    const ctxC = await prepare("t06c");
    const processB = await seedProcess(ctxB);
    await seedVehicleMap(ctxB, "100", processB);
    const processC = await seedProcess(ctxC);
    await seedVehicleMap(ctxC, "100", processC);

    // Mesmas chaves de origem nas três organizações; em A o veículo não tem mapa.
    const batchA = await ctxA.runner.run(
      m02Input(ctxA.tenantId, [
        { name: "vistoriacarro", rows: [validRow("vistoriacarro", "1", { vi_assinatura: SIGNATURE_BASE64, vi_obs: "OBSERVACAO SINTETICA DE A" })] },
      ]),
    );
    assert.equal(batchA.state, "done");
    assert.equal(batchA.rows_held, 1n, "em A a linha fica em espera: o veículo não resolve");
    const batchB = await ctxB.runner.run(
      m02Input(ctxB.tenantId, [
        {
          name: "vistoriacarro",
          rows: [fullRow("vistoriacarro", "1"), validRow("vistoriacarro", "2", { vi_assinatura: SIGNATURE_BASE64, vi_es: "", vi_obs: "OBSERVACAO SINTETICA DE B" })],
        },
      ]),
    );
    assert.equal(batchB.state, "done");
    const batchC = await ctxC.runner.run(m02Input(ctxC.tenantId, [{ name: "vistoriacarro", rows: [fullRow("vistoriacarro", "1")] }]));
    assert.equal(batchC.state, "done");

    const role = ctxA.role;
    const posture = await ctxA.admin.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname::text = ${role.roleName}
    `;
    assert.equal(posture.length, 1, "o papel efêmero existe");
    assert.equal(posture[0]!.rolsuper, false, "NOSUPERUSER");
    assert.equal(posture[0]!.rolbypassrls, false, "NOBYPASSRLS");

    const visible = await withTenantRls(role.client, ctxA.tenantId, async (tx) => ({
      maps: await tx.legacyInspectionMap.findMany(),
      records: await tx.historicalRecord.findMany(),
      issues: await tx.legacyImportIssue.findMany(),
      attachments: await tx.historicalAttachment.findMany(),
      runs: await tx.checklistRun.findMany(),
      links: await tx.impoundProcessChecklistLink.findMany(),
    }));
    assert.ok(visible.maps.length > 0, "há mapa de A para ler");
    assert.ok(visible.records.length > 0, "há acervo de A para ler");
    assert.ok(visible.issues.length > 0, "há pendência de A para ler");
    assert.ok(visible.attachments.length > 0, "há anexo de A para ler");
    assert.ok(visible.maps.every((row) => row.tenant_id === ctxA.tenantId), "só mapa de A");
    assert.ok(visible.records.every((row) => row.tenant_id === ctxA.tenantId), "só acervo de A");
    assert.ok(visible.issues.every((row) => row.tenant_id === ctxA.tenantId), "só pendência de A");
    assert.ok(visible.attachments.every((row) => row.tenant_id === ctxA.tenantId), "só anexo de A");
    assert.equal(visible.runs.length, 0, "A não tem run");
    assert.equal(visible.links.length, 0, "A não tem vínculo");
    assert.equal(visible.records.length, await ctxA.admin.historicalRecord.count({ where: { tenant_id: ctxA.tenantId } }), "nada de B nem de C");

    // Sem contexto nenhum, o FORCE ROW LEVEL SECURITY não devolve linha de organização alguma.
    assert.deepEqual(await role.client.legacyInspectionMap.findMany(), [], "sem GUC, nenhum mapa");
    assert.deepEqual(await role.client.historicalRecord.findMany(), [], "sem GUC, nenhum acervo");
    // legacy_import_issues: a política daquela tabela (migração de outro bloco) não tolera o GUC vazio que
    // sobra na conexão do pool — `invalid input syntax for type uuid: ""`, medido e registrado no diário.
    // O isolamento dela é medido pelo contexto do vizinho, que é a propriedade que o plano nomeia.
    const issuesFromB = await withTenantRls(role.client, ctxB.tenantId, (tx) => tx.legacyImportIssue.findMany());
    assert.ok(issuesFromB.every((issue) => issue.tenant_id === ctxB.tenantId), "no contexto de B, nenhuma pendência de A");
    assert.equal(
      issuesFromB.some((issue) => visible.issues.some((mine) => mine.id === issue.id)),
      false,
      "a pendência de A não aparece para B",
    );
    assert.deepEqual(await role.client.historicalAttachment.findMany(), [], "sem GUC, nenhum anexo");

    // Escrita cruzada é recusada pela política, e a leitura cruzada não apaga nada do vizinho.
    await assert.rejects(
      withTenantRls(role.client, ctxB.tenantId, (tx) =>
        tx.legacyInspectionMap.create({
          data: {
            tenant_id: ctxA.tenantId,
            source_system: SOURCE_SYSTEM,
            source_table: "vistoriacarro",
            source_key: "cruzada",
            epoch: "y2023",
            vehicle_kind: "CAR",
            direction: "E",
            import_batch_id: ctxA.seedBatchId,
          },
        }),
      ),
      /row-level security/,
      "o contexto de B não cria mapa de A",
    );
    const deleted = await withTenantRls(role.client, ctxB.tenantId, (tx) =>
      tx.legacyInspectionMap.deleteMany({ where: { tenant_id: ctxA.tenantId } }),
    );
    assert.equal(deleted.count, 0, "deleteMany cruzado não atinge o vizinho");
    assert.equal(await ctxA.admin.legacyInspectionMap.count({ where: { tenant_id: ctxA.tenantId } }), 1, "o mapa de A sobrevive");
    assert.equal(await ctxB.admin.legacyInspectionMap.count({ where: { tenant_id: ctxB.tenantId } }), 2, "os mapas de B também");
  });

  // ── T-06 [L] — acervo, pendência, anexo e vínculo não vazam com as mesmas chaves ──

  test("B-LEG-M02-15a T-06 [L]: acervo, pendência, anexo e vínculo de B não aparecem para A com as mesmas chaves de origem", async () => {
    const ctxA = await prepare("t06la");
    const ctxB = await prepare("t06lb");
    const processB = await seedProcess(ctxB);
    await seedVehicleMap(ctxB, "100", processB);

    await ctxA.runner.run(
      m02Input(ctxA.tenantId, [
        { name: "vistoriacarro", rows: [validRow("vistoriacarro", "1", { vi_assinatura: SIGNATURE_BASE64, vi_obs: "OBSERVACAO SINTETICA DE A" })] },
      ]),
    );
    await ctxB.runner.run(
      m02Input(ctxB.tenantId, [
        {
          name: "vistoriacarro",
          rows: [fullRow("vistoriacarro", "1"), validRow("vistoriacarro", "2", { vi_assinatura: SIGNATURE_BASE64, vi_es: "", vi_obs: "OBSERVACAO SINTETICA DE B" })],
        },
      ]),
    );

    const role = ctxA.role;
    const visible = await withTenantRls(role.client, ctxA.tenantId, async (tx) => ({
      records: await tx.historicalRecord.findMany(),
      maps: await tx.legacyInspectionMap.findMany(),
      issues: await tx.legacyImportIssue.findMany(),
      attachments: await tx.historicalAttachment.findMany(),
      runs: await tx.checklistRun.findMany(),
    }));
    const inB = {
      records: await ctxB.admin.historicalRecord.findMany({ where: { tenant_id: ctxB.tenantId } }),
      maps: await ctxB.admin.legacyInspectionMap.findMany({ where: { tenant_id: ctxB.tenantId } }),
      issues: await ctxB.admin.legacyImportIssue.findMany({ where: { tenant_id: ctxB.tenantId } }),
      attachments: await ctxB.admin.historicalAttachment.findMany({ where: { tenant_id: ctxB.tenantId } }),
      runs: await ctxB.admin.checklistRun.findMany({ where: { tenant_id: ctxB.tenantId } }),
    };
    assert.equal(inB.records.length, 2, "B tem dado efetivo");
    assert.equal(inB.attachments.length, 3, "B tem anexo de assinatura nas duas linhas");
    assert.equal(inB.issues.length, 1, "B tem a própria pendência");
    assert.equal(inB.runs.length, 1, "B tem a própria run");
    for (const table of ["records", "maps", "issues", "attachments", "runs"] as const) {
      const visibleIds = new Set(visible[table].map((row) => row.id));
      assert.ok(
        inB[table].every((row) => !visibleIds.has(row.id)),
        `nenhum id de B aparece no que A lê (${table})`,
      );
    }

    // O mapa de veículo de B não resolve para A: a linha de A fica em espera e nenhum vínculo nasce.
    assert.equal(await ctxA.admin.impoundProcess.count({ where: { tenant_id: ctxA.tenantId } }), 0, "A não tem processo próprio");
    assert.equal(await ctxA.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctxA.tenantId } }), 0, "nenhum vínculo com o processo de B");
    assert.equal(await ctxB.admin.impoundProcessChecklistLink.count({ where: { tenant_id: ctxB.tenantId } }), 1, "o vínculo de B é só de B");
    assert.equal(visible.runs.length, 0, "A não tem run");
    assert.equal(visible.issues.length, 1, "a pendência de A é a própria");
    assert.equal(visible.issues[0]!.issue_code, "ORPHAN_PARENT");
    assert.match(visible.issues[0]!.reason!, /^vi_id_veic:no_unique_destination$/);
    assert.equal(visible.attachments.length, 1, "o anexo de A é o próprio");
    assert.equal(visible.attachments[0]!.status, "pending_ingestion");
    assert.equal(visible.attachments[0]!.source_column, "vi_assinatura");
    assert.equal(JSON.stringify(visible).includes(SIGNATURE_BASE64), false, "o texto da assinatura não aparece em nenhuma das tabelas");
  });

  // ── Arnês dentro do bloco: organização, usuário, modelos de pátio e lote-semente ──

  const prepare = async (tag: string, options: PrepareOptions = {}): Promise<TestContext> => (await harness()).prepare(tag, options);

  /** A 15a não cria processo de custódia: o teste semeia o destino do veículo, como a virada fará. */
  async function seedProcess(ctx: TestContext, tag = "processo"): Promise<string> {
    return withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
      const service = await tx.serviceCatalog.create({ data: { tenant_id: ctx.tenantId, name: `Diaria sintetica ${tag}` } });
      const profile = await tx.jurisdictionProfile.create({
        data: {
          tenant_id: ctx.tenantId,
          name: `Perfil sintético ${tag}`,
          scope: "PUBLIC_AGREEMENT",
          daily_model: "ROLLING_24H",
          daily_cap: "SIX_MONTHS",
          daily_service_catalog_id: service.id,
        },
      });
      const process = await tx.impoundProcess.create({
        data: {
          tenant_id: ctx.tenantId,
          profile_id: profile.id,
          origin_authority: "Autoridade sintetica",
          vehicle_unidentified: true,
          unidentified_reason: "Em identificacao",
          status: "LOTTED",
          entered_at: new Date("2023-04-01T00:00:00.000Z"),
          custody_seq_head: 0,
          regime_scope: "PUBLIC_AGREEMENT",
          regime_owner_notif_days: 10,
          regime_notice_edict_day: 30,
          regime_auction_eligible_day: 60,
          regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H",
          regime_daily_cap: "SIX_MONTHS",
          regime_daily_service_catalog_id: service.id,
          regime_release_requirements: [],
        },
      });
      return process.id;
    });
  }

  /** De-para veículo → processo pela porta declarada do D6 (LegacyRecordMap), nunca por adivinhação. */
  async function seedVehicleMap(ctx: TestContext, sourceKey: string, processId: string): Promise<void> {
    await ctx.repo.putRecordMap(ctx.tenantId, {
      sourceSystem: SOURCE_SYSTEM,
      sourceTable: "veiculos",
      sourceKey,
      targetModel: "ImpoundProcess",
      targetId: processId,
      relationType: "1:1",
      importBatchId: ctx.seedBatchId,
    });
  }
}

// ── Helpers (módulo) ──

type PrepareOptions = {
  readonly skipTypes?: readonly YardVehicleInspectionType[];
  readonly duplicateTypes?: readonly YardVehicleInspectionType[];
};

type YardTemplateFixture = {
  readonly id: string;
  readonly version: number;
  readonly componentIdByKey: ReadonlyMap<string, string>;
};

type TestContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly seedBatchId: string;
  /** Modelos onde a vistoria importada grava: a versão 1 do legado (decisão do dono, D-DONO-1812 item 3). */
  readonly templates: ReadonlyMap<YardVehicleInspectionType, YardTemplateFixture>;
  /** Cópias correntes e publicadas, as que o serviço vivo usa. */
  readonly currentTemplates: ReadonlyMap<YardVehicleInspectionType, YardTemplateFixture>;
  readonly repo: PrismaLegacyImportRepository;
  readonly runner: LegacyImportBatchRunner;
  readonly admin: PrismaClient;
  readonly role: EphemeralRole;
  newRole(): Promise<EphemeralRole>;
};

/** Texto sintético de assinatura: nunca conteúdo real, e o teste prova que ele não é gravado. */
const SIGNATURE_BASE64 = Buffer.from("ASSINATURA-SINTETICA-M02-15A", "utf8").toString("base64");
const SPEC_BY_TABLE: ReadonlyMap<string, (typeof LEGACY_M02_TABLE_SPECS)[number]> = new Map(
  LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec]),
);
const COMPONENT_TYPE_BY_KEY: ReadonlyMap<string, string> = new Map(
  YARD_CHECKLIST_TEMPLATE_DEFINITIONS.flatMap((definition) =>
    definition.components.map((component) => [component.key, component.type] as const),
  ),
);
const M14_COLUMNS = compileLegacyColumnPlan(readInventory());
/** As 27 tabelas do M14 entram VAZIAS: o que este arquivo exerce é a projeção do M02. */
const M14_TABLES = emptyM14Tables(M14_COLUMNS);
const M14_MANIFEST = syntheticManifest(M14_TABLES);

function componentTypeOf(table: string, column: string): string {
  return COMPONENT_TYPE_BY_KEY.get(`${table}.${column}`) ?? "technical";
}

function civilDateInSaoPaulo(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** Todas as colunas do catálogo, vazias; chave e veículo já apontando para a origem semeada. */
function baseRow(table: string, overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const spec = SPEC_BY_TABLE.get(table)!;
  return {
    ...Object.fromEntries(spec.columns.map((column) => [column, null])),
    [spec.keyColumn]: "1",
    [spec.vehicleColumn]: "100",
    ...overrides,
  };
}

/** Linha válida e mínima (nenhuma resposta): sentido E, data civil e hora no fuso de origem. */
function validRow(table: string, key: string, overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const spec = SPEC_BY_TABLE.get(table)!;
  return {
    ...baseRow(table),
    [spec.keyColumn]: key,
    [spec.directionColumn]: "E",
    [spec.dateColumn]: "2023-04-10",
    ...(spec.timeColumn === null ? {} : { [spec.timeColumn]: "14:30" }),
    ...overrides,
  };
}

/** Linha com as colunas do catálogo preenchidas (A17): item S, texto sintético, assinatura sintética. */
function fullRow(table: string, key: string, overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const spec = SPEC_BY_TABLE.get(table)!;
  const filled: Record<string, unknown> = {};
  for (const column of spec.columns) {
    const type = componentTypeOf(table, column);
    if (type === "signature") filled[column] = SIGNATURE_BASE64;
    else if (type === "observation") filled[column] = column === spec.kmColumn ? "12345" : `SINT ${column.toUpperCase()}`;
    else if (type === "single_choice") filled[column] = "S";
    else filled[column] = `tec-${column}`;
  }
  return {
    ...filled,
    [spec.keyColumn]: key,
    [spec.vehicleColumn]: "100",
    [spec.directionColumn]: "E",
    [spec.dateColumn]: "2023-04-10",
    ...(spec.timeColumn === null ? {} : { [spec.timeColumn]: "14:30" }),
    ...(spec.kmColumn === null ? {} : { [spec.kmColumn]: "12345" }),
    ...overrides,
  };
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

function emptyM14Tables(columns: ReturnType<typeof compileLegacyColumnPlan>) {
  const byTable = new Map<string, ReturnType<typeof compileLegacyColumnPlan>[number][]>();
  for (const column of columns) {
    byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  }
  return [...byTable.keys()].sort().map((name) => {
    const selected = byTable.get(name)!;
    const key =
      selected.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ??
      selected[0]!.column;
    return { name, keyColumns: [key], rows: [] as readonly Record<string, unknown>[] };
  });
}

function syntheticManifest(tables: readonly { name: string; rows: readonly unknown[] }[]): Record<string, number> {
  return Object.fromEntries(tables.map((table) => [table.name, table.rows.length]));
}

/** Entrada do runner pela porta de produção: M14 vazio + a projeção do M02 por tabela (E2.3-D2). */
function m02Input(tenantId: string, tables: readonly { name: string; rows: readonly Record<string, unknown>[] }[]) {
  return {
    tenantId,
    sourceSystem: SOURCE_SYSTEM,
    sourceSnapshot: "synthetic-db-snapshot",
    extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1",
    dictionaryVersion: "dictionary-v1",
    scope: "archive" as const,
    columns: M14_COLUMNS,
    tables: M14_TABLES,
    manifest: M14_MANIFEST,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
    m02Projection: { snapshotDate: SNAPSHOT_DATE, tables },
  };
}

/** T-04 — falha forçada por extensão do cliente: reconhece a linha pelo TEXTO marcador, não por contagem. */
function injectAnswerFailure(client: PrismaClient, marker: string): PrismaClient {
  return client.$extends({
    query: {
      checklistRunAnswer: {
        async createMany({ args, query }) {
          const rows = (args.data ?? []) as readonly { value?: unknown }[];
          if (rows.some((answer) => typeof answer.value === "string" && answer.value.includes(marker))) {
            throw new Error(`falha-injetada-t04:${marker}`);
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

/** Os 4 modelos de pátio semeados do catálogo exportado, no padrão do prisma/seed.ts (E3.4). */
async function seedYardTemplates(
  admin: PrismaClient,
  tenantId: string,
  options: PrepareOptions,
): Promise<Map<YardVehicleInspectionType, YardTemplateFixture>> {
  const templates = new Map<YardVehicleInspectionType, YardTemplateFixture>();
  await withTenantRls(admin, tenantId, async (tx) => {
    for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
      const type = definition.vehicleInspectionType;
      if (options.skipTypes?.includes(type)) continue;
      const copies = options.duplicateTypes?.includes(type) ? 2 : 1;
      for (let copy = 0; copy < copies; copy += 1) {
        const template = await tx.checklistTemplate.create({
          data: {
            tenant_id: tenantId,
            name: copy === 0 ? definition.name : `${definition.name} (copia sintetica)`,
            description: "Modelo padrão versionado da vistoria de entrada e saída do pátio.",
            type: "custom",
            status: "published",
            version: 1,
            schema: { kind: "yard_inspection", vehicleInspectionType: type },
            published_at: new Date("2026-11-01T00:00:00.000Z"),
          },
        });
        await tx.checklistTemplateComponent.createMany({
          data: definition.components.map((component, orderIndex) => ({
            tenant_id: tenantId,
            template_id: template.id,
            component_key: component.key,
            type: component.type,
            label: component.label,
            required: false,
            order_index: orderIndex,
            config: { ...component.config, sourceTable: component.sourceTable, sourceColumn: component.sourceColumn },
            validation_rules: {},
            visibility_rules: {},
          })),
        });
        if (copy === 0) {
          const components = await tx.checklistTemplateComponent.findMany({
            where: { tenant_id: tenantId, template_id: template.id },
          });
          templates.set(type, {
            id: template.id,
            version: template.version,
            componentIdByKey: new Map(components.map((component) => [component.component_key, component.id])),
          });
        }
      }
    }
  });
  return templates;
}

/**
 * B-GRV-VEICULO-CUSTODIA-VIRADA (AJUSTE-PEQUENO-SEM-EMENDA): a importação grava contra a versão 1 do
 * legado, materializada pela mesma função que o importador chama (idempotente).
 */
async function materializeLegacyBaselines(
  admin: PrismaClient,
  tenantId: string,
  actorUserId: string,
): Promise<Map<YardVehicleInspectionType, YardTemplateFixture>> {
  const baselines = new Map<YardVehicleInspectionType, YardTemplateFixture>();
  await withTenantRls(admin, tenantId, async (tx) => {
    await ensureLegacyYardChecklistV1Templates(tx, { tenantId, actorUserId });
    const rows = await tx.checklistTemplate.findMany({
      where: { tenant_id: tenantId, schema: { path: ["kind"], equals: LEGACY_YARD_BASELINE_SCHEMA_KIND } },
      include: { components: true },
    });
    for (const row of rows) {
      const type = (row.schema as { vehicleInspectionType: YardVehicleInspectionType }).vehicleInspectionType;
      baselines.set(type, {
        id: row.id,
        version: row.version,
        componentIdByKey: new Map(row.components.map((component) => [component.component_key, component.id])),
      });
    }
  });
  return baselines;
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  // Arnês das suítes irmãs (tests/legacy-import-runner-db.test.ts): o 2º argumento de createEphemeralRole
  // é a CONNECTION STRING do ambiente; a fixture devolve { roleName, client, drop } com papel
  // NOSUPERUSER NOBYPASSRLS criado sob trava de catálogo.
  const roles: EphemeralRole[] = [];
  const role = await createEphemeralRole(admin, connectionString!);
  roles.push(role);
  const created: string[] = [];

  async function newRole(): Promise<EphemeralRole> {
    const createdRole = await createEphemeralRole(admin, connectionString!);
    roles.push(createdRole);
    return createdRole;
  }

  // Cada subteste recebe organização, usuário, modelos e lote-semente PRÓPRIOS: as contagens são
  // absolutas por organização e a chave única de origem não colide entre subtestes.
  async function prepare(tag: string, options: PrepareOptions = {}): Promise<TestContext> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({
      data: { name: `Vistoria M02 ${tag} ${suffix}`, slug: `m0215a-${tag}-${suffix}` },
    });
    created.push(tenant.id);
    const user = await withTenantRls(admin, tenant.id, (tx) =>
      tx.user.create({
        data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `m0215a-${tag}-${suffix}@example.test` },
      }),
    );
    const currentTemplates = await seedYardTemplates(admin, tenant.id, options);
    const templates = await materializeLegacyBaselines(admin, tenant.id, user.id);
    // O mapa de veículo carrega FK tenant-first para o lote: o lote-semente existe antes de qualquer de-para.
    const seedBatch = await withTenantRls(admin, tenant.id, (tx) =>
      tx.legacyImportBatch.create({
        data: {
          tenant_id: tenant.id,
          source_snapshot: "synthetic-seed-snapshot",
          extractor_version: "extractor-v1",
          transformer_version: "transformer-v1",
          dictionary_version: "dictionary-v1",
          scope: "archive",
        },
      }),
    );
    const repo = new PrismaLegacyImportRepository(role.client as PrismaClient);
    return {
      tenantId: tenant.id,
      userId: user.id,
      seedBatchId: seedBatch.id,
      templates,
      currentTemplates,
      repo,
      runner: new LegacyImportBatchRunner(repo),
      admin,
      role,
      newRole,
    };
  }

  return { admin, role, roles, prepare, newRole, tenantIds: (): string[] => [...created] };
}
