import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const migration = "20270110141400_grant_money_report_screens";
const sql = readFileSync(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const screens = ["screen:reports.financialTitles", "screen:reports.monthlyAuthority"];
// Estado congelado da migração: D-DONO-0101 acrescentou Contas a legacy_finance na migração do pacote,
// sem conceder Relatório mensal. O drill desta migração histórica continua com seus seis papéis.
const eligibleRoleKeys = ["super_admin", "platform_admin", "tenant_admin", "manager", "finance", "auditor"].sort();

test("relatórios financeiros: migração aditiva concede as duas chaves só aos papéis elegíveis", () => {
  assert.match(sql, /^BEGIN;\n[\s\S]*\nCOMMIT;\n?$/);
  assert.doesNotMatch(sql, /\b(?:DELETE|UPDATE|TRUNCATE|DROP|ALTER)\b/i);
  assert.match(sql, /r\.tenant_id IS NULL/);
  const roles = /r\.key IN \(([^)]+)\)/.exec(sql);
  assert.ok(roles);
  assert.deepEqual([...roles[1]!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort(), eligibleRoleKeys);
  for (const screen of screens) {
    assert.ok(sql.includes(`('${screen}',`));
  }
});

const url = process.env.DATABASE_URL;
test("relatórios financeiros: migração repetível e prefixo quebrado atômico", { skip: !url }, async (t) => {
  const kit = await openPrismaKit(url!, "report_screens");
  t.after(() => kit.close());
  const db: PrismaClient = kit.owner;
  const tenant = await db.tenant.create({ data: { name: "Teste de relatório", slug: "teste-relatorio-permissoes" } });
  await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: "Gestor próprio", scope: "tenant" } });
  for (const key of [...eligibleRoleKeys, "operator"]) {
    await ensureSharedGlobalRole(db, { key });
  }
  const statements = sql.trim().split(/;\s*(?:\n|$)/).map((part) => part.trim()).filter(Boolean).slice(1, -1);
  assert.equal(statements.length, 2);
  const query = { where: { permission: { key: { in: screens } } }, select: { role: { select: { key: true, tenant_id: true } }, permission: { select: { key: true } } } } as const;
  const pairs = async () => (await db.rolePermission.findMany(query))
    .map(({ role, permission }) => `${role.tenant_id ?? "sistema"}|${role.key}|${permission.key}`).sort();
  const target = { key: { in: screens } };
  const countKeys = () => db.permission.count({ where: target });
  assert.equal(await countKeys(), 2, "deploy cria as duas chaves");
  await db.$transaction([
    db.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL),
    db.rolePermission.deleteMany({ where: { permission: target } }),
    db.permission.deleteMany({ where: target }),
  ]);
  for (let prefix = 1; prefix <= statements.length; prefix++) {
    await assert.rejects(db.$transaction([
      ...statements.slice(0, prefix).map((statement) => db.$executeRawUnsafe(statement)),
      db.$executeRawUnsafe("SELECT * FROM money_report_migration_prefix_failure"),
    ]));
    assert.deepEqual(await pairs(), [], `prefixo ${prefix} não deixa concessões`);
    assert.equal(await countKeys(), 0, `prefixo ${prefix} não deixa chaves`);
  }
  const expected = eligibleRoleKeys.flatMap((role) => screens.map((key) => `sistema|${role}|${key}`)).sort();
  for (let run = 0; run < 2; run++) {
    await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await pairs(), expected);
    assert.equal(await countKeys(), 2);
  }
});
