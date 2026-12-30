#!/usr/bin/env node
// B-ASS-03 · F4 — gerador da constante censurada do medidor (R-MED-9).
// Conecta ao Postgres (DATABASE_URL) e escreve `src/modules/subscription-billing/metering/censored-tables.ts`
// com as tabelas do schema `public` que têm `relforcerowsecurity = true` E coluna `tenant_id` NOT NULL,
// exceto as globalmente excluídas: cloud_charge_rules, roles, platform_audit_logs.
// Regenerar: DATABASE_URL=postgresql://... node scripts/gen-tenant-tables.mjs

import { buildMeteringTables, buildTechnicalTables } from "./build-metering-census.mjs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("gen-tenant-tables: DATABASE_URL ausente");
  process.exit(1);
}

const EXCLUDED = new Set(["cloud_charge_rules", "roles", "platform_audit_logs"]);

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
  const approved = buildMeteringTables();
  // Tabela técnica está registrada no censo e fica fora do rateio: não falta nem entra na constante.
  const technical = buildTechnicalTables();
  const missing = tables.filter((name) => !approved.includes(name) && !technical.includes(name));
  const extra = approved.filter((name) => !tables.includes(name));
  if (process.argv.includes("--check")) {
    if (missing.length || extra.length) throw new Error(`censo divergente; faltando no registro=${JSON.stringify(missing)} sobrando=${JSON.stringify(extra)}`);
    console.log(`gen-tenant-tables: ${approved.length} tabelas aprovadas, catálogo idêntico`);
  } else {
    console.log(JSON.stringify({ schemaVersion: 1, kind: "metering-draft", include: missing, exclude: extra }, null, 2));
  }
} finally {
  await admin.$disconnect();
}