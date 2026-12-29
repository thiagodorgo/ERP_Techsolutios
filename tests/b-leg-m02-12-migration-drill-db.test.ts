// B-LEG-M02-12a (§7.1, T-12A-12) — drill da migração `20261215120000_link_process_print_to_versioned_document`.
//
// O "drill" compara o texto normalizado real do catálogo do Postgres (`pg_get_constraintdef` /
// `pg_indexes.indexdef`) com o texto esperado, caractere por caractere após remover espaços em branco
// redundantes. Nada de `some(regex)`: uma FK `ON DELETE SET NULL` ou um índice de coluna única passariam
// em uma checagem solta e deixariam o vínculo versão→impressão sem a proteção física prometida.
import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import test, { after } from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M02-12a: drill de migração no Postgres", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  const [{ prisma }] = await Promise.all([import("../src/database/prisma.js")]);

  after(async () => {
    await prisma.$disconnect();
  });

  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

  for (const [previous, current, addedType] of [
    ["20261215120000_link_process_print_to_versioned_document", "20270105140537_b_leg_m02_12_entry_inspection_print", "ENTRY_INSPECTION_TERM"],
    ["20270105140537_b_leg_m02_12_entry_inspection_print", "20270106142300_allow_exit_inspection_term_print", "EXIT_INSPECTION_TERM"],
  ] as const) test(`T-12B-01-db: cada prefixo reverte a ampliação sem perder o CHECK anterior (${addedType})`, async () => {
    const oldMigration = new URL(`../prisma/migrations/${previous}/migration.sql`, import.meta.url);
    const migration = new URL(`../prisma/migrations/${current}/migration.sql`, import.meta.url);
    const original = splitStatements(readFileSync(oldMigration, "utf8"))
      .find(({ text }) => /ADD CONSTRAINT "process_document_prints_type_chk"\s+CHECK/.test(text));
    assert.ok(original);
    const statements = splitStatements(readFileSync(migration, "utf8"));
    assert.equal(statements[0]?.code, "BEGIN");
    assert.equal(statements.at(-1)?.code, "COMMIT");
    const body = statements.slice(1, -1);
    assert.equal(body.length, 2);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE TEMP TABLE process_document_prints (document_type text NOT NULL) ON COMMIT DROP`;
      await tx.$executeRawUnsafe(original.text);
      await tx.$executeRaw`INSERT INTO pg_temp.process_document_prints VALUES ('DRIVER_TERM')`;
      const readCheck = () => tx.$queryRaw<{ def: string }[]>`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'process_document_prints_type_chk' AND conrelid = 'pg_temp.process_document_prints'::regclass
      `;
      const before = await readCheck();
      assert.equal(before.length, 1);
      assert.ok(!before[0]!.def.includes(`'${addedType}'`), "o tipo novo ainda não existe antes da migração");
      for (let length = 1; length <= body.length; length += 1) {
        await tx.$executeRaw`SAVEPOINT migration_prefix`;
        for (const statement of body.slice(0, length)) {
          await tx.$executeRawUnsafe(statement.text);
        }
        if (length === 1) assert.deepEqual(await readCheck(), []);
        else assert.ok((await readCheck())[0]!.def.includes(`'${addedType}'`));
        await assert.rejects(tx.$queryRaw`SELECT 1 / 0`, /division by zero/);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT migration_prefix`;
        await tx.$executeRaw`RELEASE SAVEPOINT migration_prefix`;
        assert.deepEqual(await readCheck(), before);
        assert.deepEqual(await tx.$queryRaw`SELECT document_type FROM pg_temp.process_document_prints`,
          [{ document_type: "DRIVER_TERM" }]);
      }
    });
  });

  // 20270105140537_b_leg_m02_12_entry_inspection_print — WIDEN sem relaxar o CHECK.
  test("T-12B-01-db: CHECK de tipos tem o texto integral do predicado ampliado", async () => {
    const rows = await prisma.$queryRawUnsafe<{ def: string }[]>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = 'process_document_prints_type_chk' AND conrelid = 'process_document_prints'::regclass`,
    );
    assert.equal(rows.length, 1);
    assert.equal(normalize(rows[0]!.def), normalize("CHECK ((document_type = ANY (ARRAY['TRANSPORT_AUTHORIZATION'::text, 'DRIVER_TERM'::text, 'REPAIR_SHOP_TERM'::text, 'RELEASE_RECEIPT'::text, 'AUCTION_COMMITMENT_TERM'::text, 'REPAIR_PRESENTATION_TERM'::text, 'JUDICIAL_RELEASE_TERM'::text, 'ENTRY_INSPECTION_TERM'::text, 'EXIT_INSPECTION_TERM'::text, 'AUCTION_RELEASE_TERM'::text])))"));
  });

  test("T-12A-12: FK process_document_prints_tenant_id_versioned_document_id_fkey tem a definição inteira", async () => {
    const rows = await prisma.$queryRawUnsafe<{ def: string }[]>(
      `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conname = 'process_document_prints_tenant_id_versioned_document_id_fkey'`,
    );
    assert.ok(rows.length > 0, "FK process_document_prints_tenant_id_versioned_document_id_fkey não existe");

    const expected = normalize(
      "FOREIGN KEY (tenant_id, versioned_document_id) REFERENCES impound_process_documents(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    );
    const actual = normalize(rows[0]!.def);
    assert.equal(actual, expected, "a definição da FK não bate com o contrato (ON UPDATE CASCADE / ON DELETE RESTRICT)");
  });

  test("T-12A-12: índice process_document_prints_tenant_versioned_document_idx tem a definição inteira", async () => {
    const rows = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(
      `SELECT indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'process_document_prints'
          AND indexname = 'process_document_prints_tenant_versioned_document_idx'`,
    );
    assert.ok(rows.length > 0, "índice process_document_prints_tenant_versioned_document_idx não existe");

    const expected = normalize(
      "CREATE INDEX process_document_prints_tenant_versioned_document_idx ON public.process_document_prints USING btree (tenant_id, versioned_document_id)",
    );
    const actual = normalize(rows[0]!.indexdef);
    assert.equal(actual, expected, "a definição do índice não bate com o contrato (btree em tenant_id + versioned_document_id)");
  });
}
