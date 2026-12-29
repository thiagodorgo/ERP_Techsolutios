import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertLegacyArchiveProjection,
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  LegacyArchiveProjectionError,
} from "../src/modules/legacy-archive/legacy-archive.types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261201000000_add_legacy_archive";
const migrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(
  /\r\n/g,
  "\n",
);

type InventoryRow = {
  itemId: string;
  table: string;
  field: string;
  description: string;
};

const inventory = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m14.csv"), "utf8")
  .replace(/\r\n/g, "\n")
  .trim()
  .split("\n")
  .slice(1)
  .map((line): InventoryRow => {
    const [itemId, , , description] = line.split(";");
    assert.ok(itemId && description, `linha inválida no inventário: ${line}`);
    const [table, field] = itemId.split(".", 2);
    assert.ok(table && field, `item sem tabela/campo: ${itemId}`);
    return { itemId, table, field, description };
  });

test("B-LEG-M14-02 S1: as 27 versões cobrem as 330 colunas do M14 e as extensões das fontes compartilhadas uma vez", () => {
  assert.equal(inventory.length, 330);
  // B-LEG-M09-01: o censo M14 é derivado do inventário M14 (fonte), não do registro inteiro — o
  // registro também carrega usuarios (M11-02) e as 6 tabelas do M09, cada uma com o seu dono.
  const m14Tables = new Set(inventory.map((row) => row.table));
  const m14Schemas = Object.entries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS).filter(([table]) => m14Tables.has(table));
  assert.equal(m14Schemas.length, 27);
  const promotedToV2 = new Set(["atendimento", "atendimento_seguradora", "autoridades", "motoristas", "conta_corrente"]);

  const documented = new Map<string, string>();
  for (const [table, schema] of m14Schemas) {
    const version = table === "itens_planilha" ? 3 : promotedToV2.has(table) ? 2 : 1;
    assert.equal(schema.version, `${table}@${version}`);
    const classes = [
      ["payload", schema.payloadFields],
      ["attachment", schema.attachmentFields],
      ["redacted", schema.redactedFields],
      ["structure", schema.structureFields],
    ] as const;
    for (const [classification, fields] of classes) {
      for (const field of fields) {
        const itemId = `${table}.${field}`;
        assert.equal(documented.has(itemId), false, `${itemId} foi classificado duas vezes`);
        documented.set(itemId, classification);
      }
    }
  }

  const m03SharedColumns = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m03.csv"), "utf8")
    .trim().split(/\r?\n/).slice(1).map((row) => row.split(";"))
    .filter(([table]) => m14Tables.has(table!))
    .map(([table, column]) => `${table}.${column}`);
  const expected = new Set([
    ...inventory.map((row) => row.itemId), ...m03SharedColumns,
    "conta_corrente.cc_tipo_pessoa", "conta_corrente.card_last4", "itens_planilha.it_id", "itens_planilha.it_empresa",
  ]);
  assert.equal(documented.size, expected.size);
  assert.deepEqual([...documented.keys()].sort(), [...expected].sort());
  assert.deepEqual(
    inventory.filter((row) => row.description.includes("HistoricalAttachment")).map((row) => row.itemId).sort(),
    ["duvidas.dv_obs", "mensagens.ms_mensagem"],
  );
  assert.deepEqual(
    inventory.filter((row) => row.description.includes("credencial removida")).map((row) => row.itemId).sort(),
    ["config.token_check_tudo", "token.token"],
  );
  assert.deepEqual(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.webhook.redactedFields, ["wh_resposta"]);
  assert.deepEqual(
    m14Schemas
      .filter(([, schema]) => schema.structureOnly)
      .map(([table]) => table)
      .sort(),
    ["feriados_municipais", "log_navegacao", "notificacao", "veiculos_renajud"],
  );
});

test("B-LEG-M14-02 S2: a projeção aceita só campos tipados e recusa token, storage key e base64 em qualquer nível", () => {
  assert.doesNotThrow(() =>
    assertLegacyArchiveProjection("status_veiculos", { sv_id: 5, sv_descricao: "Em pátio" }),
  );

  const rejected = [
    () => assertLegacyArchiveProjection("token", { token: "segredo-sintetico" }),
    () =>
      assertLegacyArchiveProjection("status_veiculos", {
        sv_id: 5,
        sv_descricao: { storage_key: "privado" },
      }),
    () =>
      assertLegacyArchiveProjection("fotos", {
        ft_id: 1,
        ft_foto1: "data:image/png;base64,QUJD",
      }),
    () =>
      assertLegacyArchiveProjection("fotos", {
        ft_id: 1,
        ft_foto1: "/9j/4AAQSkZJRgABQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB",
      }),
    () =>
      assertLegacyArchiveProjection("webhook", {
        wh_resposta: JSON.stringify({ access_token: "segredo-sintetico" }),
      }),
  ];
  for (const attempt of rejected) {
    assert.throws(attempt, LegacyArchiveProjectionError);
  }
});

test("B-LEG-M14-02 S3: a migração é aditiva, transacional e trava payload sensível no próprio PostgreSQL", () => {
  const executable = migrationSql
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.deepEqual(
    [...migrationSql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]),
    ["historical_records", "historical_attachments", "historical_links"],
  );
  for (const table of ["historical_records", "historical_attachments", "historical_links"]) {
    assert.match(migrationSql, new RegExp(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`));
    assert.match(migrationSql, new RegExp(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`));
    assert.match(migrationSql, new RegExp(`CREATE POLICY "${table}_tenant_isolation"`));
  }
  assert.match(migrationSql, /historical_records_payload_keys_chk/);
  assert.match(
    migrationSql,
    /CREATE UNIQUE INDEX "historical_records_origin_key"\s+ON "historical_records"\("tenant_id", "source_table", "source_key"\);/,
  );
  assert.match(migrationSql, /storage\[_-\]\?key/);
  assert.match(migrationSql, /base64/);
  assert.match(migrationSql, /token/);
});

test("B-LEG-M14-02 S4: nomes físicos da migração cabem em 63 bytes e seguem o nome esperado pelo Prisma", () => {
  const objectNames = [
    ...migrationSql.matchAll(/CREATE (?:UNIQUE )?INDEX "([^"]+)"/g),
    ...migrationSql.matchAll(/CONSTRAINT "([^"]+)"/g),
    ...migrationSql.matchAll(/CREATE POLICY "([^"]+)"/g),
  ].map((match) => match[1]!);
  const overLimit = objectNames.filter((name) => Buffer.byteLength(name, "utf8") > 63);
  assert.deepEqual(overLimit, []);
  assert.match(
    migrationSql,
    /CREATE INDEX "historical_links_tenant_id_target_entity_type_target_entity_idx"/,
  );
});
