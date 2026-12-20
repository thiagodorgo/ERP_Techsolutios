import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, describe } from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F6-03/04/05/06-DB exigem DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  describe("B-LEG-M03-03 F-6 — snapshot financeiro no PostgreSQL", () => {
    let db: any;
    const tenantId = randomUUID();
    const processId = randomUUID();
    const serviceCatalogId = randomUUID();
    const createdIds: string[] = [];

    before(async () => {
      const { createPrismaClient } = await import("../src/database/pg-connection.js");
      db = createPrismaClient(connectionString);
    });

    after(async () => {
      if (!db) return;
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const id of createdIds) await tx.$executeRawUnsafe("DELETE FROM process_charges WHERE id = $1::uuid", id);
      });
      await db.$disconnect();
    });

    test("T-F6-05-DB objeto nomeado tem predicado completo e snapshot é imutável", async () => {
      const objects = await db.$queryRawUnsafe<Array<{ constraint_def: string; trigger_def: string; function_def: string }>>(`
        SELECT pg_get_constraintdef(c.oid) AS constraint_def,
               pg_get_triggerdef(t.oid) AS trigger_def,
               pg_get_functiondef(p.oid) AS function_def
          FROM pg_constraint c
          JOIN pg_trigger t ON t.tgname = 'process_charges_cap_base_immutable' AND NOT t.tgisinternal
          JOIN pg_proc p ON p.proname = 'process_charges_cap_base_immutable'
         WHERE c.conname = 'process_charges_item_cap_base_required'
      `);
      assert.equal(objects.length, 1);
      assert.equal(normalize(objects[0]!.constraint_def), "CHECK (((service_catalog_id IS NULL) OR (informed_quantity IS NULL) OR (cap_base_quantity IS NOT NULL))) NOT VALID");
      assert.equal(normalize(objects[0]!.trigger_def), "CREATE TRIGGER process_charges_cap_base_immutable BEFORE UPDATE ON public.process_charges FOR EACH ROW EXECUTE FUNCTION process_charges_cap_base_immutable()");
      assert.equal(
        normalize(objects[0]!.function_def),
        "CREATE OR REPLACE FUNCTION public.process_charges_cap_base_immutable() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN IF NEW.cap_base_quantity IS DISTINCT FROM OLD.cap_base_quantity THEN RAISE EXCEPTION 'process_charges.cap_base_quantity is immutable' USING ERRCODE = 'restrict_violation'; END IF; RETURN NEW; END; $function$",
      );

      const id = await insertItem("8.000000");
      await assert.rejects(
        db.$executeRawUnsafe("UPDATE process_charges SET cap_base_quantity = 9 WHERE id = $1::uuid", id),
        /cap_base_quantity is immutable/,
      );
      const row = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", id);
      assert.equal(row[0]?.cap_base_quantity, "8.000000");
    });

    test("T-F6-04-DB falha após o INSERT reverte a transação inteira", async () => {
      const id = randomUUID();
      await assert.rejects(
        db.$transaction(async (tx: any) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe(insertSql(), id, tenantId, processId, serviceCatalogId, "8.000000");
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
          await tx.$executeRawUnsafe("UPDATE process_charges SET cap_base_quantity = 9 WHERE id = $1::uuid", id);
        }),
        /cap_base_quantity is immutable/,
      );
      const count = await db.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM process_charges WHERE id = $1::uuid", id);
      assert.equal(count[0]?.n, 0, "resposta de erro implica delta zero");
    });

    test("T-F6-06-DB legado NULL permanece; novo item exige snapshot inclusive zero", async () => {
      const legacyId = randomUUID();
      createdIds.push(legacyId);
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(insertSql(false), legacyId, tenantId, processId, null, null);
      });
      const legacy = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string | null }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", legacyId);
      assert.equal(legacy[0]?.cap_base_quantity, null);

      const dailyId = randomUUID();
      createdIds.push(dailyId);
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(
          `INSERT INTO process_charges
          (id, tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, currency, service_catalog_id, billing_mode, cap_base_quantity, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'DAILY', 900001, DATE '2026-12-19', 1, 1, 1, 'BRL', $4::uuid, 'DAILY', NULL, now(), now())`,
          dailyId,
          tenantId,
          processId,
          serviceCatalogId,
        );
      });
      const daily = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string | null }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", dailyId);
      assert.equal(daily[0]?.cap_base_quantity, null, "diária automática não passa por capBaseFor");

      await assert.rejects(
        db.$transaction(async (tx: any) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe(insertSql(), randomUUID(), tenantId, processId, serviceCatalogId, null);
        }),
        /process_charges_item_cap_base_required/,
      );
      const zeroId = await insertItem("0.000000");
      const zero = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", zeroId);
      assert.equal(zero[0]?.cap_base_quantity, "0.000000");
    });

    async function insertItem(capBase: string): Promise<string> {
      const id = randomUUID();
      createdIds.push(id);
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(insertSql(), id, tenantId, processId, serviceCatalogId, capBase);
      });
      return id;
    }
  });
}

function insertSql(withItem = true): string {
  return `INSERT INTO process_charges
    (id, tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency, service_catalog_id, billing_mode, informed_quantity, cap_base_quantity, created_at, updated_at)
    VALUES ($1::uuid, $2::uuid, $3::uuid, 'ADDITIONAL', 1, 1, 1, 'BRL', $4::uuid, ${withItem ? "'DISTANCE'" : "NULL"}, ${withItem ? "1" : "NULL"}, $5::decimal, now(), now())`;
}

function normalize(value: string): string {
  return value.replaceAll('"', "").replace(/\s+/g, " ").trim();
}
