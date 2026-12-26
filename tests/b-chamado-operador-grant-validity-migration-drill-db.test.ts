import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync(new URL("../prisma/migrations/20261231100000_allow_permanent_user_permission_grants/migration.sql", import.meta.url), "utf8");
const old = `CHECK (("effect" = 'deny' OR "expires_at" IS NOT NULL) AND ("expires_at" IS NULL OR "expires_at" > "starts_at"))`;

test("[CA-07] liberação sem prazo passa a valer no banco, sem mexer nas existentes e sem meia migração", async () => {
  const statements = sql.replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  const body = statements.slice(1, -1);
  assert.equal(body.length, 2);
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const [real] = await db.$queryRawUnsafe<Array<{ def: string }>>(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'user_permission_grants_validity_check' AND conrelid = 'public.user_permission_grants'::regclass",
    );
    assert.doesNotMatch(real?.def ?? "", /deny/, "a restrição aplicada no banco é a nova");
    await db.$transaction(async (tx) => {
      const run = (text: string) => tx.$executeRawUnsafe(text);
      const refused = async (text: string) => {
        await run("SAVEPOINT tentativa");
        await assert.rejects(run(text), /user_permission_grants_validity_check/);
        await run("ROLLBACK TO SAVEPOINT tentativa");
      };
      const permanent = "INSERT INTO user_permission_grants VALUES (3, 'allow', now(), NULL)";
      await run('CREATE TEMP TABLE user_permission_grants (id int, effect text, starts_at timestamptz, expires_at timestamptz) ON COMMIT DROP');
      await run(`ALTER TABLE user_permission_grants ADD CONSTRAINT user_permission_grants_validity_check ${old}`);
      await run("INSERT INTO user_permission_grants VALUES (1, 'allow', now(), now() + interval '1 day'), (2, 'deny', now(), NULL)");
      await refused(permanent);
      // Queda depois da primeira sentença: o envelope desfaz tudo e a regra antiga continua inteira.
      await run("SAVEPOINT prefixo");
      await run(body[0]!);
      await run("ROLLBACK TO SAVEPOINT prefixo");
      await refused(permanent);
      for (const statement of body) await run(statement);
      await run(permanent);
      await refused("INSERT INTO user_permission_grants VALUES (4, 'allow', now(), now() - interval '1 day')");
      const rows = await tx.$queryRawUnsafe<Array<{ id: number }>>("SELECT id FROM user_permission_grants ORDER BY id");
      assert.deepEqual(rows.map(({ id }) => id), [1, 2, 3]);
    });
  } finally {
    await db.$disconnect();
  }
});
