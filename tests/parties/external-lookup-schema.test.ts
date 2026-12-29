import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = new URL("../../prisma/migrations/20261203123000_add_external_owner_lookup/migration.sql", import.meta.url);

test("migração da consulta externa é transacional, tenant-first, RLS e append-only", async () => {
  const sql = await readFile(migration, "utf8");
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /COMMIT;\s*$/);
  for (const table of ["external_lookup_limits", "external_lookup_daily_usages", "external_lookup_calls"]) {
    assert.match(sql, new RegExp(`CREATE TABLE "${table}"`));
    assert.match(sql, new RegExp(`'${table}'`));
  }
  assert.match(sql, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "user_id"\)/);
  assert.match(sql, /external_lookup_calls_block_mutation/);
  assert.match(sql, /'parties:external_lookup'/);
  assert.match(sql, /'operator','parties:external_lookup'/);
});

test("registro privado não é exposto pelo DTO da rota", async () => {
  const source = await readFile(new URL("../../src/modules/parties/external-lookup/external-lookup.controller.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /resultOpaque|result_opaque|opaqueResult/);
  const vehicleLookupStart = source.indexOf("  async lookupVehicle(");
  assert.ok(vehicleLookupStart > 0, "os métodos veiculares têm classificação própria no contrato HTTP");
  assert.doesNotMatch(source.slice(0, vehicleLookupStart), /unitCost|currency/);
  assert.doesNotMatch(source, /documentKey|document_key/, "a sugestão t1-14 só expõe documento MASCARADO");
  assert.match(source, /remainingToday/);
  assert.match(source, /externalDocumentMasked/);
  assert.match(source, /externalDisplayNameMasked/);
});
