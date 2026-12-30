import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, prepareM04Archive, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL ?? "";
assert.ok(url, "M04 origin exige DATABASE_URL do backend-postgres.");

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];

test("T-61 · de-para exato, revisão imutável, replay de par e retenção de identidade incompatível", async (t) => {
  const admin = createPrismaClient(url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try {
      await admin.historicalLink.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.yard.deleteMany({ where });
      await admin.branch.deleteMany({ where });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  await admin.tenant.create({ data: { id: tenantId, name: "Origem sintética M04", slug: `m04-origin-${tenantId}` } });
  const prove: M04ProveSource = ({ origin }) => {
    if (origin.table === "financeiras" && origin.sourceKey === " 007 ") {
      return { pair: { table: "centro_custo", sourceKey: "007" } };
    }
    if (origin.table === "centro_custo") return { pair: { table: "financeiras", sourceKey: " 007 " } };
    return origin.table === "financeiras" && origin.sourceKey === "007" ? {} : null;
  };
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const runner = new LegacyImportBatchRunner(repository);
  function input(sourceSnapshot: string, name: string, partner = "Centro", reverse = false) {
    const rows = Object.fromEntries(sources.map((source): [string, M04SourceRow[]] => [source, []]));
    rows.financeiras = [
      { sourceKey: " 007 ", row: { fn_id: "1", fn_nome: name } },
      { sourceKey: "007", row: { fn_id: "1", fn_nome: "Financeira" } },
    ];
    rows.centro_custo = [{ sourceKey: "007", row: { cc_id: "1", cc_descricao: partner } }];
    if (reverse) rows.financeiras.reverse();
    return {
      tenantId, sourceSystem: "synthetic-m04-origin", sourceSnapshot, extractorVersion: "fixture-v1",
      transformerVersion: reverse ? "fixture-v2" : "fixture-v1", dictionaryVersion: "fixture-v1", scope: "finance",
      columns: [], tables: [], manifest: {},
      m04Projection: { inventory, rows, manifest: Object.fromEntries(sources.map((table) => [table, rows[table]!.length])) },
    } satisfies RunLegacyImportInput;
  }
  const readMaps = () => admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } });
  const readRecords = () => admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } });
  const first = await runner.run(input("first", "Financeira"));
  assert.equal(m04CheckpointOf(first.checkpoint)?.applied, 2);
  assert.equal(first.rows_read, 3n);
  const originalMaps = await readMaps();
  const originalRecords = await readRecords();
  assert.equal(originalRecords.length, 3);
  assert.deepEqual(originalMaps.map((map) => map.source_key).sort(), [" 007 ", "007", "007"]);
  assert.ok(originalMaps.every((map) => map.relation_type === "1:N" && map.source_key_normalized === "7"));
  assert.equal(m04CheckpointOf((await runner.run(input("replay", "Financeira", "Centro", true))).checkpoint)?.replayed, 2);
  assert.deepEqual(await readMaps(), originalMaps);
  assert.deepEqual(await readRecords(), originalRecords);

  const changed = await runner.run(input("changed", "Financeira revisada"));
  assert.equal(m04CheckpointOf(changed.checkpoint)?.divergent, 1);
  assert.equal(m04CheckpointOf(changed.checkpoint)?.applied, 0);
  assert.equal(m04CheckpointOf(changed.checkpoint)?.replayed, 1);
  const revisions = await readRecords();
  assert.equal(revisions.length, 4);
  for (const original of originalRecords) assert.deepEqual(revisions.find(({ id }) => id === original.id), original);
  const revisedMaps = await readMaps();
  assert.equal(revisedMaps.filter(({ source_key }) => source_key === " 007 ").length, 2);

  const conflict = input("conflict", "Conflito", "Centro revisado");
  const prepared = prepareM04Archive(tenantId, conflict.sourceSystem, conflict, conflict.m04Projection, prove);
  const candidate = prepared.units.find((unit) => unit.length === 2)!.find(({ origin }) => origin.table === "financeiras")!.record;
  const reserved = await admin.historicalRecord.create({ data: {
    ...where, source_system: conflict.sourceSystem, source_table: candidate.sourceTable, source_key: candidate.sourceKey,
    record_class: "historical", period_state: "historical", payload_schema_version: candidate.payloadSchemaVersion,
    integrity_sha256: candidate.integritySha256, payload: { fn_nome: "Outra imagem" },
  } });
  await assert.rejects(runner.run(conflict), /legacy_import_blocking_issues_open/);
  const retained = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: conflict.sourceSnapshot } });
  assert.equal(m04CheckpointOf(retained.checkpoint)?.retained, 1);
  assert.equal(retained.rows_held, 2n);
  assert.deepEqual(await readMaps(), revisedMaps);
  assert.deepEqual((await readRecords()).filter(({ id }) => id !== reserved.id), revisions);
  assert.deepEqual(await admin.historicalRecord.findUnique({ where: { id: reserved.id } }), reserved);
  const holds = await admin.legacyImportIssue.findMany({ where: { ...where, import_batch_id: retained.id } });
  assert.deepEqual(holds.map(({ reason }) => reason), ["m04_chave_reservada", "m04_chave_reservada"]);
  assert.equal(await admin.financialTitle.count({ where }), 0);
  assert.equal(await admin.financialEntry.count({ where }), 0);

  const batchCount = await admin.legacyImportBatch.count({ where });
  const unproven = input("unproven", "Financeira");
  unproven.m04Projection.rows.financeiras![1] = { sourceKey: "sem-prova", row: { fn_id: "1" } };
  await assert.rejects(runner.run(unproven), /legacy_m04_source_unproven:financeiras/);
  assert.equal(await admin.legacyImportBatch.count({ where }), batchCount);

  const branch = await admin.branch.create({ data: { ...where, name: "Filial da prova", code: "M04O", kind: "FILIAL" } });
  const yardBatch = await repository.createBatch(tenantId, { ...input("patios", "prova"), scope: "yard" });
  const yards: Record<string, string> = {};
  for (const side of ["A", "B"]) {
    const yard = await admin.yard.create({ data: {
      ...where, branch_id: branch.id, name: `Pátio ${side}`, address: "Endereço sintético",
    } });
    yards[side] = yard.id;
    await admin.legacyRecordMap.create({ data: {
      ...where, source_system: "synthetic-m04-origin", source_table: "patios", source_key: side,
      source_key_normalized: side, target_model: "Yard", target_id: yard.id, relation_type: "1:1", import_batch_id: yardBatch.id,
    } });
  }

  const identityFields = ["revision", "digest", "original", "links", "references"] as const;
  for (const field of identityFields) {
    for (const [first, second] of [["A", "B"], ["B", "A"]] as const) {
      await t.test(`G-01 · T-61 · Prisma · ${field} ${first} → ${second}`, async () => {
        const key = `prova-${field}-${first}`;
        let side = first;
        let reverseKeys = false;
        const target = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined,
          () => ({ yardSourceKey: field === "links" ? side : "A" }));
        const project = target.projectM04Archive.bind(target);
        target.projectM04Archive = (tenant, projection, lease) => {
          const entry = projection.prepared.units[0]![0]!;
          const record = { ...entry.record };
          // Isola cada campo sem recalcular os demais no projetor.
          if (field === "revision") record.sourceKey = `m04rev:${record.sourceKey.slice(7, -1)}${side.toLowerCase()}`;
          if (field === "digest") record.integritySha256 = side.toLowerCase().repeat(64);
          if (field === "original") record.payload = { ...record.payload, ct_valor: side };
          if (reverseKeys) record.payload = Object.fromEntries(Object.entries(record.payload).reverse());
          const prepared = { ...projection.prepared, units: [[{ ...entry, record, missingReferences: reverseKeys ? [...entry.missingReferences, ...entry.missingReferences] : entry.missingReferences }]] };
          return project(tenant, { ...projection, prepared }, lease);
        };
        const run = async (value: "A" | "B", snapshot: string) => {
          side = value;
          const rows = Object.fromEntries(sources.map((table): [string, M04SourceRow[]] => [table, []]));
          const row = field === "references"
            ? { ct_banco: value === "A" ? 1 : "1", ct_cliente_forn: value === "B" ? 1 : "1" }
            : { ct_banco: "1", ct_cliente_forn: "1" };
          rows.contas = [{ sourceKey: key, row: { ...row, ct_emissao: "2026-01-01" } }];
          const request = input(`${key}-${snapshot}`, "prova");
          await assert.rejects(new LegacyImportBatchRunner(target).run({
            ...request, m04Projection: { inventory, rows, manifest: Object.fromEntries(sources.map((table) => [table, rows[table]!.length])) },
          }), /legacy_import_blocking_issues_open/);
          const result = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: request.sourceSnapshot } });
          return m04CheckpointOf(result.checkpoint)!;
        };
        const evidence = async () => {
          const maps = await admin.legacyRecordMap.findMany({ where: { ...where, source_key: key }, orderBy: { id: "asc" } });
          const records = await admin.historicalRecord.findMany({
            where: { ...where, id: { in: maps.map((map) => map.target_id) } },
            include: { links: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" },
          });
          return { maps, records };
        };
        await run(first, "original");
        const before = await evidence();
        assert.equal(before.records.length, 1);
        assert.equal((await run(first, "igual")).replayed, 1);
        assert.deepEqual(await evidence(), before);
        const changed = await run(second, "diferente");
        assert.deepEqual([changed.replayed, changed.divergent, changed.nextUnitIndex], [0, 1, 1]);
        const after = await evidence();
        assert.equal(after.maps.length, 2);
        assert.equal(after.records.length, 2);
        const old = before.records[0]!;
        assert.deepEqual(after.records.find(({ id }) => id === old.id), old);
        const fresh = after.records.find(({ id }) => id !== old.id)!;
        assert.deepEqual(old.links.map((link) => link.target_entity_id), [yards[field === "links" ? first : "A"]]);
        assert.deepEqual(fresh.links.map((link) => link.target_entity_id), [yards[field === "links" ? second : "A"]]);
        if (field === "references") {
          assert.deepEqual(fresh.payload, old.payload);
          assert.notEqual(fresh.content_ref, old.content_ref);
        }
        if (field === "links") {
          const ref = legacyIssueKeyRef(fresh.source_system, fresh.source_table, fresh.source_key);
          const issues = await admin.legacyImportIssue.findMany({ where: { ...where, source_key_ref: ref } });
          assert.deepEqual(issues.map(({ reason }) => reason), ["m04_par_recombinado"]);
        }
        reverseKeys = true;
        assert.equal((await run(second, "repetida")).replayed, 1);
        assert.deepEqual(await evidence(), after);
        if (field === "links") {
          await admin.historicalLink.create({ data: {
            ...where, historical_record_id: fresh.id, target_entity_type: "Yard", target_entity_id: yards[first]!,
            relation: "record_yard", match_confidence: "exact", import_batch_id: fresh.import_batch_id,
          } });
          const withExtra = await evidence();
          const next = await run(second, "vinculo-excedente");
          assert.deepEqual([next.replayed, next.divergent, next.nextUnitIndex], [0, 1, 1]);
          const restored = await evidence();
          assert.equal(restored.maps.length, 3);
          assert.equal(restored.records.length, 3);
          for (const previous of withExtra.records) {
            const preserved = restored.records.find(({ id }) => id === previous.id)!;
            assert.deepEqual(preserved, previous);
          }
          const linked = restored.records.find(({ id }) => id !== old.id && id !== fresh.id)!;
          assert.deepEqual(linked.links.map((link) => link.target_entity_id), [yards[second]]);
          assert.equal((await run(second, "replay-terceira")).replayed, 1);
          assert.deepEqual(await evidence(), restored);
        }
      });
    }
  }
});
