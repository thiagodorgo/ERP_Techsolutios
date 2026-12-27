import "./fixtures/legacy-m01/prisma-mode.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyM01ProjectionCounters } from "../src/modules/legacy-import/legacy-import.types.js";
import { reconcile } from "./fixtures/legacy-m01/reconcile.js";
import { additional, sentinels } from "./fixtures/legacy-m01/rows.js";
import { createWorld, prepareLoad, readLoad, sourceSystem } from "./fixtures/legacy-m01/world.js";

test("legacy-m01-load-db: M14 materializa a carga M01 no PostgreSQL", async (t) => {
  const { h, a, b, c } = await createWorld(t);
  const input = await prepareLoad(h, a, b);
  const archive = await input.archive();
  const batch = await input.run();
  const saved = await readLoad(h, a);
  const checkpoint = (batch.checkpoint as { m01: LegacyM01ProjectionCounters }).m01;
  const maps = saved.maps.filter((row) => row.target_model === "ImpoundProcess");
  const process = (key: string) => {
    const mapping = maps.find((row) => row.source_key === key);
    assert.ok(mapping);
    assert.equal(mapping.import_batch_id, a.batchId);
    return saved.processes.find((row) => row.id === mapping.target_id);
  };
  const issues = (key: string) => saved.issues.filter((issue) =>
    issue.source_table === "veiculos" && issue.source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos", key));

  await t.test("T-06: mapa, processo, histórico, espera e soma por situação e pátio", async () => {
    assert.equal(batch.id, a.batchId);
    assert.deepEqual([checkpoint.total, checkpoint.projected, checkpoint.held], [4, 3, 1]);
    assert.deepEqual(checkpoint.pendingByReason, { patio_nao_mapeado: 1 });
    assert.equal(checkpoint.noticesByReason.venda_importada_conferir, 1);
    assert.deepEqual(maps.map((map) => map.source_key).sort(), ["5", "6", "8"]);
    assert.equal(saved.processes.length, 3);
    const active = process("5");
    assert.equal(active?.status, "ACTIVE_CUSTODY");
    assert.equal(active.yard_id, a.yards.get("P2"));
    assert.equal(active.profile_id, a.profiles.get("P2"));
    assert.equal(active.entered_at?.toISOString(), "2026-03-10T17:05:00.000Z");
    const closed = process("6");
    assert.equal(closed?.status, "CLOSED");
    assert.equal(closed.yard_id, a.yards.get("P1"));
    assert.equal(closed.entered_at, null);
    const history = saved.records.find((row) => row.source_table === "veiculos" && row.source_key === "6");
    assert.equal(history?.period_state, "closed");
    assert.equal(history.import_batch_id, a.batchId);
    assert.equal((history.payload as { ve_data_saida: string }).ve_data_saida, "2026-04-10");
    assert.equal(saved.inspections.length, 2);
    const { report } = reconcile(a, input, saved);
    const vehicleCounts = report.keys.counts.tables.find((table) => table.sourceTable === "veiculos");
    assert.deepEqual([vehicleCounts?.preservedCount, vehicleCounts?.heldCount], [3, 1]);
    assert.deepEqual(report.declaredValue.map((row) => [row.statusRef, row.sourceCents, row.targetCents]),
      [["5", "1501", "1501"], ["6", "2499", "2499"]]);
    assert.deepEqual(report.dimensions.filter((row) => row.axis === "status").map((row) => [row.ref, row.targetCount]),
      [["5", 2], ["6", 1], ["8", 1]]);
  });

  await t.test("M01-12b: credencial do velho não chega a tabela nenhuma", async () => {
    const storedPatios = saved.records.filter((row) => row.source_table === "patios");
    assert.equal(storedPatios.length, 2);
    for (const row of storedPatios) {
      assert.equal(Object.hasOwn(row.payload as object, "pa_s2p_token"), false);
      assert.equal(Object.hasOwn(row.payload as object, "pa_s2p_secretkey"), false);
    }
    const { report } = reconcile(a, input, saved);
    for (const marker of sentinels) {
      assert.equal(JSON.stringify({ archive, report, checkpoint }).includes(marker), false);
    }
    // Só conta ocorrências nas linhas da organização da fixture. Nenhum payload sai da consulta.
    await withTenantRls(h.client, a.tenantId, async (tx) => {
      const tables = await tx.$queryRaw<Array<{ name: string }>>`
        SELECT c.table_name AS name FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid'
          AND t.table_type = 'BASE TABLE'
      `;
      assert.ok(tables.some(({ name }) => name === "historical_records"));
      for (const { name } of tables) {
        assert.match(name, /^[a-z][a-z0-9_]*$/);
        const [result] = await tx.$queryRaw<Array<{ hits: number }>>`
          SELECT count(*)::int AS hits FROM ${Prisma.raw(`"${name}"`)} AS row_data
          WHERE tenant_id = ${a.tenantId}::uuid
            AND (strpos(to_jsonb(row_data)::text, ${sentinels[0]}) > 0 OR strpos(to_jsonb(row_data)::text, ${sentinels[1]}) > 0)
        `;
        assert.equal(result!.hits, 0, name);
      }
    });
  });

  await t.test("M01-12b: sv 8 nasce leilão encerrado, venda não desfeita", () => {
    const decision = input.decisions.find((row) => row.sourceKey === "8");
    // B-LEG-M06-08: o leiloado do sistema antigo nasce como leilão encerrado, com a venda importada a conferir.
    assert.equal(decision?.kind, "work");
    assert.equal(decision.impoundStatus, "AUCTION_CLOSED");
    assert.equal(process("8")?.status, "AUCTION_CLOSED");
    const sale = saved.records.find((row) => row.source_table === "veiculos" && row.source_key === "8");
    const extra = saved.records.find((row) => row.source_table === "veiculos_adicional" && row.source_key === "81");
    assert.equal((sale?.payload as { ve_status: string }).ve_status, "8");
    assert.deepEqual(extra?.payload, additional[0]);
    assert.ok(issues("8").some((issue) => issue.reason.split(";").includes("venda_importada_conferir") && issue.state === "open"));
  });

  await t.test("M01-12b: pátio de outra organização vai à espera", async () => {
    assert.equal(input.rows.find((row) => row.ve_id === "9")?.ve_patio, "P-B");
    assert.ok(b.yards.has("P-B"));
    const decision = input.decisions.find((row) => row.sourceKey === "9");
    assert.equal(decision?.kind, "hold");
    assert.equal(decision.reason, "patio_nao_mapeado");
    assert.ok(issues("9").some((issue) => issue.reason === "patio_nao_mapeado" && issue.state === "open"));
    assert.equal(maps.some((map) => map.source_key === "9"), false);
    assert.equal(saved.processes.some((row) => row.yard_id === b.yards.get("P-B")), false);
    assert.equal((await readLoad(h, b)).processes.length, 0);
    assert.equal((await readLoad(h, c)).processes.length, 0);
  });
});
