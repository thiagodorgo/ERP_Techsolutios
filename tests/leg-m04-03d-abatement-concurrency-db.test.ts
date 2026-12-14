import "dotenv/config";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T16 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para a prova do predicado." });
} else {
  test("corridas de quitação e estorno preservam o predicado do abatimento", async () => {
    const source = await readFile(new URL("../src/modules/financial-titles/financial-title-prisma.repository.ts", import.meta.url), "utf8");
    assert.equal((source.match(/OR abatement_amount = 0/g) ?? []).length, 1, "estorno sem abatimento exige abatimento zero");
    assert.match(source, /paid_amount \+ abatement_amount \+ \(\$\{input\.amount \+ abatementAmount\}\).* = amount/s);
    const client = new Client({ connectionString });
    await client.connect();
    try {
      const check = await client.query<{ definition: string }>("SELECT pg_get_constraintdef(oid, true) AS definition FROM pg_constraint WHERE conname='financial_titles_abatement_settles_check'");
      assert.equal(check.rows.length, 1);
      assert.equal(check.rows[0]!.definition, "CHECK (abatement_amount >= 0::numeric AND (abatement_amount = 0::numeric OR status = 'paid'::text AND (paid_amount + abatement_amount) = amount))");
    } finally {
      await client.end();
    }
  });
}
