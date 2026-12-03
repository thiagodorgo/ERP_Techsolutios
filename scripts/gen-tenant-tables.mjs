#!/usr/bin/env node
// B-ASS-03 · F4 — gerador da constante censurada do medidor (R-MED-9).
// Conecta ao Postgres (DATABASE_URL) e escreve `src/modules/subscription-billing/metering/censored-tables.ts`
// com as tabelas do schema `public` que têm `relforcerowsecurity = true` E coluna `tenant_id` NOT NULL,
// exceto as globalmente excluídas: cloud_charge_rules, roles, platform_audit_logs.
// Regenerar: DATABASE_URL=postgresql://... node scripts/gen-tenant-tables.mjs

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const url = process.env.DATABASE_URL;
const offline = process.argv.includes("--offline");
if (!url && !offline) {
  console.error("gen-tenant-tables: DATABASE_URL ausente");
  process.exit(1);
}

const EXCLUDED = new Set(["cloud_charge_rules", "roles", "platform_audit_logs"]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "src/modules/subscription-billing/metering/censored-tables.ts");

if (offline) {
  const current = [...readFileSync(target, "utf8").matchAll(/^\s+"([^"]+)",$/gm)].map((match) => match[1]);
  const schema = readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
  const migrationSql = readdirSync(path.join(root, "prisma/migrations"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readFileSync(path.join(root, "prisma/migrations", entry.name, "migration.sql"), "utf8"))
    .join("\n");
  const tables = new Set(current);
  for (const model of schema.matchAll(/^model\s+\w+\s*\{([\s\S]*?)^\}/gm)) {
    const body = model[1];
    const table = body.match(/@@map\("([^"]+)"\)/)?.[1];
    if (!table || !/^\s*tenant_id\s+String\s+.*@db\.Uuid/m.test(body)) continue;
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`ALTER TABLE "${escaped}" FORCE ROW LEVEL SECURITY`, "i").test(migrationSql)) {
      tables.add(table);
    }
  }
  writeTables([...tables].filter((name) => !EXCLUDED.has(name)).sort());
  process.exit(0);
}

const { PrismaPg } = await import("@prisma/adapter-pg");
const { PrismaClient } = await import("@prisma/client");
const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

try {
  const rows = await admin.$queryRawUnsafe(`
    SELECT c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND c.relforcerowsecurity = true
       AND a.attname = 'tenant_id'
       AND NOT a.attisdropped
       AND a.attnotnull
     ORDER BY c.relname`);
  const tables = rows.map((row) => row.name).filter((name) => !EXCLUDED.has(name));
  writeTables(tables);
} finally {
  await admin.$disconnect();
}

function writeTables(tables) {
  const lines = [
    "// B-ASS-03 · F4 — constante censurada do medidor, GERADA por `node scripts/gen-tenant-tables.mjs`.",
    "// Não editar à mão. Tabelas do schema `public` com `relforcerowsecurity = true` E `tenant_id` NOT NULL,",
    "// exceto cloud_charge_rules / roles / platform_audit_logs (R-MED-9).",
    "export const CENSORED_TENANT_TABLES = [",
    ...tables.map((name) => `  "${name}",`),
    "] as const;",
    "",
  ];
  writeFileSync(target, lines.join("\n"), "utf8");
  console.log(`gen-tenant-tables: ${tables.length} tabelas gravadas em ${target}`);
}
