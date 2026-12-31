import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const directory = new URL("../prisma/migrations/", import.meta.url);
const ctePermissions = "20270114080100_add_cte_screen_and_manual_entry_permissions";
const purgeLiveReferences = "20270114070100_attachment_purge_live_references";

/** O que cada migração instala no catálogo. A concessão do CT-e não muda o catálogo, só os dados. */
const drills = new Map<string, readonly string[]>([
  ["20270117090100_payout_refund_observations", [
    "column:payout_outbox_events.refund_observation_tokens",
    "function:payout_check_refusal_dispatch()",
  ]],
  ["20270117090200_payout_refund_recovery_evidence", [
    "column:payout_outbox_events.refund_recovery_evidence",
    "function:payout_check_refusal_dispatch()",
  ]],
  ["20270114070000_attachment_pending_purge", [
    "column:attachments.purge_requested_at",
    "constraint:attachments.attachments_pending_purge_non_fiscal_check",
    "index:attachments_pending_purge_by_tenant_idx",
  ]],
  [purgeLiveReferences, [
    "column:attachments.purge_started_at",
    "constraint:attachments.attachments_purge_start_check",
    "trigger:attachments.attachments_check_inserted_purge_mark",
    "trigger:attachments.attachments_check_purge_mark",
    "trigger:cash_out_requests.attachment_guard_receipt_id",
    "trigger:impound_process_documents.attachment_guard_document_snapshot",
    "trigger:impound_releases.attachment_guard_authority_document_id",
    "trigger:process_exits.attachment_guard_order_document_id",
  ]],
  [ctePermissions, []],
  ["20270116150200_link_rdv_maintenance_order", [
    "column:maintenance_orders.expense_item_id",
    "constraint:maintenance_orders.maintenance_orders_expense_item_fkey",
    "index:maintenance_orders_tenant_expense_item_key",
    "constraint:expense_items.expense_items_fleet_effect_pair_check",
    "constraint:expense_items.expense_items_maintenance_effect_category_check",
  ]],
  ["20270117010200_charging_comment_charge_process", [
    "constraint:process_charges.process_charges_tenant_process_id_key",
    "constraint:process_charge_comments.process_charge_comments_charge_process_fkey",
  ]],
  ["20270117050500_auction_lot_close_reason", [
    "column:auction_lots.close_reason",
    "column:auction_lots.closed_at",
    "constraint:auction_lots.auction_lots_close_reason_chk",
  ]],
  ["20270117080100_party_write_receipts", [
    "table:party_write_receipts",
    "policy:party_write_receipts.party_write_receipts_tenant_isolation",
    "constraint:party_write_receipts.party_write_receipts_key_chk",
  ]],
  ["20270117090000_register_vehicle_margin_screen", ["permission:screen:reports.vehicleMargin"]],
  ["20270118130000_register_payment_receipts_screen", ["permission:screen:reports.paymentReceipts"]],
]);

async function snapshot(db: Client) {
  const { rows } = await db.query<{ key: string; definition: string }>(`
    SELECT 'table:' || c.relname AS key,
      jsonb_build_array(c.relkind, c.relrowsecurity, c.relforcerowsecurity)::text AS definition
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    UNION ALL
    SELECT 'column:' || c.relname || '.' || a.attname,
      jsonb_build_array(format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid))::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'constraint:' || c.relname || '.' || p.conname, pg_get_constraintdef(p.oid)
    FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid
    WHERE c.relnamespace = 'public'::regnamespace AND p.contype <> 't'
    UNION ALL
    SELECT 'index:' || indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL
    SELECT 'policy:' || tablename || '.' || policyname, concat(cmd, '|', qual, '|', with_check)
    FROM pg_policies WHERE schemaname = 'public'
    UNION ALL
    SELECT 'trigger:' || c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
    UNION ALL
    SELECT 'function:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind <> 'a'
    UNION ALL
    SELECT 'permission:' || key, coalesce(description, '') FROM permissions
    UNION ALL
    SELECT 'grant:' || p.key || ':' || r.key || ':' || coalesce(r.tenant_id::text, 'sistema'), 'sim'
    FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
    ORDER BY 1
  `);
  return new Map(rows.map(({ key, definition }) => [key, definition]));
}

test("AE e AF: cada prefixo abortado restaura o catálogo e as concessões", { timeout: 900_000 }, async (context) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL é necessária no backend-postgres");
  const database = `trem_ae_drill_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: databaseUrl });
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const db = new Client({ connectionString: url.toString() });
  const lock = createPrismaClient(databaseUrl);
  const ordered = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name).sort();
  const names = [...drills.keys()];
  for (const name of names) assert.ok(ordered.includes(name), name);

  await admin.connect();
  try {
    await withRoleCatalogLock(lock, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      for (const name of ordered) {
        const sql = readFileSync(new URL(`${name}/migration.sql`, directory), "utf8");
        const installs = drills.get(name);
        if (!installs) {
          try {
            await db.query(sql);
          } catch (cause) {
            throw new Error(`Falha ao aplicar o histórico em ${name}`, { cause });
          }
          continue;
        }

        let verified = false;
        await context.test(name, async () => {
          const statements = splitStatements(sql);
          assert.equal(statements[0]?.code, "BEGIN");
          assert.equal(statements.at(-1)?.code, "COMMIT");
          const body = statements.slice(1, -1);
          if (name === ctePermissions) {
            await db.query(`
              INSERT INTO roles (key, name, scope)
              SELECT key, key, 'tenant' FROM unnest($1::text[]) AS fixture(key)
              WHERE NOT EXISTS (SELECT 1 FROM roles WHERE roles.key = fixture.key AND tenant_id IS NULL)
            `, [["tenant_admin", "manager", "finance", "operator"]]);
          }

          const before = await snapshot(db);
          for (let k = 1; k <= body.length; k++) {
            await db.query("BEGIN");
            try {
              for (const { text } of body.slice(0, k)) await db.query(text);
              await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" }, `falha injetada após ${k} sentenças`);
            } finally {
              await db.query("ROLLBACK");
            }
            assert.deepEqual(await snapshot(db), before, `catálogo e concessões após o prefixo ${k}`);
          }

          await db.query(sql);
          const after = await snapshot(db);
          for (const key of installs) {
            assert.ok(after.has(key), key);
            assert.notEqual(after.get(key), before.get(key), `${key} é instalado por esta migração`);
          }
          if (name === purgeLiveReferences) {
            // Os gatilhos de guarda não podem levar lista de colunas ("UPDATE OF tenant_id, <coluna>"):
            // o OF grava no pg_depend uma dependência gatilho→coluna e todo rodapé de rollback com
            // DROP COLUMN passa a morrer em 2BP01. Sem o OF a função compara OLD e NEW — comportamento igual.
            const guards = [...after].filter(([, definition]) =>
              definition.includes("EXECUTE FUNCTION attachment_guard_new_reference("));
            assert.equal(guards.length, 12, "as 12 regras de referência ganham gatilho de guarda");
            for (const [key, definition] of guards) {
              assert.match(
                definition,
                /^CREATE TRIGGER attachment_guard_\w+ BEFORE INSERT OR UPDATE ON public\.\w+ FOR EACH ROW EXECUTE FUNCTION attachment_guard_new_reference\('\w+'(?:::text)?\)$/,
                `${key} sem lista de colunas`,
              );
            }
          }
          if (name === ctePermissions) {
            const grants = (permission: string) => [...after.keys()]
              .filter((key) => key.startsWith(`grant:${permission}:`)).map((key) => key.split(":").slice(-2).join(":")).sort();
            assert.deepEqual(grants("screen:patios:processo:cte"), ["finance:sistema", "manager:sistema", "tenant_admin:sistema"]);
            assert.ok(after.has("permission:fiscal_documents:manual_entry"));
            assert.deepEqual(grants("fiscal_documents:manual_entry"), [], "o lançamento manual nasce bloqueado");
          }
          if (name === "20270118130000_register_payment_receipts_screen") {
            assert.deepEqual([...after.keys()].filter((key) => key.startsWith("grant:screen:reports.paymentReceipts:")), [], "a chave nasce sem papel");
          }
          if (after.has("table:party_write_receipts")) {
            assert.equal(after.get("table:party_write_receipts"), '["r", true, true]');
          }
          verified = true;
        });
        // node:test registra a falha do subteste e resolve a promessa: pare no primeiro erro.
        if (!verified || name === names.at(-1)) break;
      }
    } finally {
      try {
        await db.end();
      } finally {
        await withRoleCatalogLock(lock, () => admin.query(`DROP DATABASE "${database}"`));
      }
    }
  } finally {
    await Promise.all([admin.end(), lock.$disconnect()]);
  }
});
