import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270110134800_add_platform_payout_share";
const repo = fileURLToPath(new URL("../", import.meta.url));
const migrations = path.join(repo, "prisma/migrations");
const rates = "platform_payout_share_rates";
const receipts = "platform_payout_share_action_receipts";
const resolve = createRequire(import.meta.url).resolve;

test("migração da fatia comercial: prefixos atômicos e upgrade real pelo Prisma", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const original = path.join(migrations, migration);
  const sql = readFileSync(path.join(original, "migration.sql"), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");

  const staged = mkdtempSync(path.join(tmpdir(), "platform-share-drill-"));
  const stagedMigrations = path.join(staged, "migrations");
  mkdirSync(stagedMigrations);
  const prefix = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < migration)
    .map((entry) => entry.name)
    .sort();
  assert.ok(prefix.includes("20270108085500_payout_platform_margin_rules"));
  for (const name of [...prefix, ...readdirSync(migrations).filter((entry) => entry === "migration_lock.toml")]) {
    cpSync(path.join(migrations, name), path.join(stagedMigrations, name), { recursive: true });
  }
  const config = path.join(staged, "prisma.config.mjs");
  writeFileSync(config, `
    import * as prisma from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};
    const defineConfig = prisma.defineConfig ?? prisma.default.defineConfig;
    export default defineConfig({
      schema: ${JSON.stringify(path.join(repo, "prisma/schema.prisma"))},
      migrations: { path: ${JSON.stringify(stagedMigrations)} },
      datasource: { url: process.env.DATABASE_URL },
    });
  `);

  const database = `platform_share_drill_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  const admin = new Client({ connectionString });
  const db = new Client({ connectionString: url.href });
  const deploy = () => execFileSync(process.execPath, [
    resolve("prisma/build/index.js"), "migrate", "deploy", "--config", config,
  ], { cwd: repo, env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe", timeout: 900_000 });

  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    try {
      deploy();
      await db.connect();
      try {
        const applied = async () => (await db.query<{ migration_name: string }>(`
          SELECT migration_name FROM "_prisma_migrations"
          WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
          ORDER BY migration_name COLLATE "C"
        `)).rows.map(({ migration_name }) => migration_name);
        assert.deepEqual(await applied(), prefix);

        const actor = randomUUID();
        const tenant = randomUUID();
        await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, 'Fixture da margem', $2)", [tenant, tenant]);
        await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
        await db.query(`
          INSERT INTO payout_platform_margin_rules
            (tenant_id, version, percentage, reason, effective_from, created_by, updated_by)
          VALUES ($1, 1, 7.125, 'Fixture histórica', '2027-01-01T00:00:00Z', $2, $2)
        `, [tenant, actor]);
        const legacy = async () => (await db.query(`
          SELECT to_jsonb(margin) AS margin, to_jsonb(tenants) AS tenant
          FROM tenants JOIN payout_platform_margin_rules AS margin ON margin.tenant_id = tenants.id
          WHERE tenants.id = $1
        `, [tenant])).rows;
        const previous = await legacy();
        assert.equal(previous.length, 1);
        const residue = async () => (await db.query(`
          SELECT to_regclass('public.${rates}') AS rates,
                 to_regclass('public.${receipts}') AS receipts,
                 to_regprocedure('public.${rates}_guard_history()') AS rate_guard,
                 to_regprocedure('public.${receipts}_guard_history()') AS receipt_guard
        `)).rows;
        const absent = [{ rates: null, receipts: null, rate_guard: null, receipt_guard: null }];
        assert.deepEqual(await residue(), absent);

        const body = statements.slice(1, -1);
        for (let length = 1; length <= body.length; length++) {
          await db.query("BEGIN");
          try {
            for (const statement of body.slice(0, length)) await db.query(statement.text);
            await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
          } finally {
            await db.query("ROLLBACK");
          }
          assert.deepEqual(await residue(), absent, `resíduo após rollback do prefixo ${length}`);
          assert.deepEqual(await legacy(), previous, `alteração histórica no prefixo ${length}`);
        }

        cpSync(original, path.join(stagedMigrations, migration), { recursive: true });
        deploy();
        assert.deepEqual(await applied(), [...prefix, migration]);
        assert.deepEqual(await legacy(), previous);
        const { rows: [initial] } = await db.query(`
          SELECT (SELECT count(*)::int FROM platform_payout_share_rates) AS rates,
                 (SELECT count(*)::int FROM platform_payout_share_action_receipts) AS receipts
        `);
        assert.deepEqual(initial, { rates: 0, receipts: 0 });
        const { rows: columns } = await db.query(`
          SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'result_public_snapshot'
        `, [receipts]);
        assert.deepEqual(columns, [{
          column_name: "result_public_snapshot", data_type: "jsonb", is_nullable: "NO", column_default: null,
        }]);
        const { rows: policies } = await db.query(`
          SELECT c.relname::text AS table_name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                 p.policyname, p.cmd, p.permissive, p.roles::text, p.qual, p.with_check
          FROM pg_policies p JOIN pg_class c ON c.relname = p.tablename
          JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = p.schemaname
          WHERE p.schemaname = 'public' AND p.tablename IN ($1, $2)
          ORDER BY c.relname::text COLLATE "C"
        `, [rates, receipts]);
        const scope = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
        assert.deepEqual(policies, [receipts, rates].map((table_name) => ({
          table_name, enabled: true, forced: true, policyname: `${table_name}_tenant_isolation`,
          cmd: "ALL", permissive: "PERMISSIVE", roles: "{public}", qual: scope, with_check: scope,
        })));

        const rateId = randomUUID();
        const createdAt = "2027-01-02T12:00:00.000Z";
        const snapshot = {
          id: rateId, rate_percent: "2.500000", status: "DRAFT", version: 1,
          effective_from: null, contract_approved_at: null, contract_approval_present: false,
          updated_at: createdAt,
        };
        await db.query(`
          INSERT INTO platform_payout_share_rates
            (id, tenant_id, rate_percent, version, reason, created_by, updated_by, created_at, updated_at)
          VALUES ($1, $2, 2.5, 1, 'Criação sintética', $3, $3, $4, $4)
        `, [rateId, tenant, actor, createdAt]);
        const { rows: [receipt] } = await db.query<{ id: string }>(`
          INSERT INTO platform_payout_share_action_receipts
            (tenant_id, actor_user_id, action_kind, client_action_id, request_fingerprint,
             result_rate_id, result_version, result_http_status, result_public_snapshot)
          VALUES ($1, $2, 'VERSION_CREATE', 'acao', repeat('a', 64), $3, 1, 201, $4)
          RETURNING id
        `, [tenant, actor, rateId, snapshot]);
        assert.ok(receipt);

        await db.query(`
          UPDATE platform_payout_share_rates
          SET contract_approved_at = $2, contract_approved_by = $3
          WHERE id = $1
        `, [rateId, "2027-01-02T12:05:00.000Z", actor]);
        await db.query(`
          UPDATE platform_payout_share_rates
          SET status = 'ACTIVE', reason = 'Ativação sintética', effective_from = '2027-01-02T12:10:00Z'
          WHERE id = $1
        `, [rateId]);
        const { rows: persisted } = await db.query(`
          SELECT rate.status, receipt.result_http_status, receipt.result_public_snapshot
          FROM platform_payout_share_rates rate JOIN platform_payout_share_action_receipts receipt
            ON (receipt.tenant_id, receipt.result_rate_id) = (rate.tenant_id, rate.id)
          WHERE receipt.id = $1
        `, [receipt.id]);
        assert.deepEqual(persisted, [{ status: "ACTIVE", result_http_status: 201, result_public_snapshot: snapshot }]);
        await assert.rejects(db.query(`
          UPDATE platform_payout_share_action_receipts
          SET result_public_snapshot = jsonb_set(result_public_snapshot, '{status}', '"ACTIVE"')
          WHERE id = $1
        `, [receipt.id]), { code: "23514", message: "platform_payout_share_action_receipt_immutable" });
        await assert.rejects(db.query(`
          UPDATE platform_payout_share_rates SET rate_percent = 8 WHERE id = $1
        `, [rateId]), { code: "23514", message: "platform_payout_share_rate_history_immutable" });
        const replacement = randomUUID();
        const changeAt = "2027-01-02T12:20:00.000Z";
        await db.query(`
          INSERT INTO platform_payout_share_rates
            (id, tenant_id, rate_percent, version, supersedes_rate_id, reason, created_by, updated_by)
          VALUES ($1, $2, 0, 2, $3, 'Substituição sintética', $4, $4)
        `, [replacement, tenant, rateId, actor]);
        await db.query("BEGIN");
        try {
          await db.query("UPDATE platform_payout_share_rates SET status = 'ARCHIVED', effective_to = $2 WHERE id = $1", [rateId, changeAt]);
          await db.query("UPDATE platform_payout_share_rates SET status = 'ACTIVE', effective_from = $2 WHERE id = $1", [replacement, changeAt]);
          await db.query("COMMIT");
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
        const { rows: versions } = await db.query(`
          SELECT id, version, status, supersedes_rate_id, effective_from, effective_to
          FROM platform_payout_share_rates WHERE tenant_id = $1 ORDER BY version
        `, [tenant]);
        assert.deepEqual(versions, [
          {
            id: rateId, version: 1, status: "ARCHIVED", supersedes_rate_id: null,
            effective_from: new Date("2027-01-02T12:10:00.000Z"), effective_to: new Date(changeAt),
          },
          {
            id: replacement, version: 2, status: "ACTIVE", supersedes_rate_id: rateId,
            effective_from: new Date(changeAt), effective_to: null,
          },
        ]);
      } finally {
        await db.end();
      }
    } finally {
      await admin.query(`DROP DATABASE "${database}"`);
    }
  } finally {
    await admin.end();
  }
});
