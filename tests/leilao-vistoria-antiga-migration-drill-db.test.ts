import "dotenv/config";

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
const migration = "20270102113000_legacy_inspection_confirmations";
const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "prisma", "migrations");
const require = createRequire(import.meta.url);

async function deployPreviousMigrations(databaseUrl: string): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "lv-migration-drill-"));
  const migrations = path.join(directory, "migrations");
  await mkdir(migrations);
  for (const entry of await readdir(source)) {
    if (entry < migration || entry === "migration_lock.toml") {
      await cp(path.join(source, entry), path.join(migrations, entry), { recursive: true });
    }
  }

  const config = path.join(directory, "prisma.config.mjs");
  const moduleUrl = pathToFileURL(require.resolve("prisma/config")).href;
  await writeFile(config, [
    `import * as prismaConfig from ${JSON.stringify(moduleUrl)};`,
    "const defineConfig = prismaConfig.defineConfig ?? prismaConfig.default?.defineConfig;",
    "export default defineConfig({",
    `  schema: ${JSON.stringify(path.join(root, "prisma", "schema.prisma"))},`,
    `  migrations: { path: ${JSON.stringify(migrations)} },`,
    "  datasource: { url: process.env.DATABASE_URL },",
    "});",
  ].join("\n"));
  await promisify(execFile)(process.execPath, [
    require.resolve("prisma/build/index.js"), "migrate", "deploy", "--config", config,
  ], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    timeout: 360_000,
  });
}

async function confirmationTable(db: pg.Client): Promise<string | null> {
  const result = await db.query<{ name: string | null }>(
    "SELECT to_regclass('public.legacy_inspection_confirmations')::text AS name",
  );
  return result.rows[0]!.name;
}

test("CA-E15 · drill por prefixo da migração de confirmação da vistoria antiga", {
  skip: connectionString ? false : "Requer PostgreSQL descartável com permissão de CREATE DATABASE.",
  timeout: 420_000,
}, async () => {
  assert.ok(connectionString);
  const sql = await readFile(path.join(source, migration, "migration.sql"), "utf8");
  const statements = sql.replace(/^\s*--[^\r\n]*$/gm, "").split(";").map((part) => part.trim()).filter(Boolean);
  assert.equal(statements.shift(), "BEGIN");
  assert.equal(statements.pop(), "COMMIT");
  assert.equal(statements.length, 5);

  const database = `lv_drill_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  const admin = new pg.Client({ connectionString });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    try {
      await deployPreviousMigrations(url.toString());
      const writer = new pg.Client({ connectionString: url.toString() });
      const reader = new pg.Client({ connectionString: url.toString() });
      try {
        await writer.connect();
        await reader.connect();
        assert.equal(await confirmationTable(reader), null);

        for (let count = 1; count <= statements.length; count++) {
          const prefix = statements.slice(0, count).join(";\n");
          try {
            await assert.rejects(writer.query(`BEGIN;\n${prefix};\nSELECT 1 / 0;\nCOMMIT;`), {
              code: "22012",
            }, `o prefixo de ${count} sentenças deve chegar à falha injetada`);
          } finally {
            await writer.query("ROLLBACK");
          }
          assert.equal(await confirmationTable(reader), null, `prefixo ${count} deixou a tabela gravada`);
        }

        await writer.query(sql);
        assert.equal(await confirmationTable(reader), "legacy_inspection_confirmations");
      } finally {
        await Promise.all([writer.end(), reader.end()]);
      }
    } finally {
      await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
});
