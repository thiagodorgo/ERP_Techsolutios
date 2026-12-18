// B-LEG-M02-12a (§7.1, T-12A-12) — drill da migração `20261215120000_link_process_print_to_versioned_document`.
//
// O "drill" compara o texto normalizado real do catálogo do Postgres (`pg_get_constraintdef` /
// `pg_indexes.indexdef`) com o texto esperado, caractere por caractere após remover espaços em branco
// redundantes. Nada de `some(regex)`: uma FK `ON DELETE SET NULL` ou um índice de coluna única passariam
// em uma checagem solta e deixariam o vínculo versão→impressão sem a proteção física prometida.
import "dotenv/config";

import assert from "node:assert/strict";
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
