import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

// B-LEG-M09-04a · T-08 — drill por prefixo da migração 20261211000000_m09_04a_removal_call_contract. Prova contra
// o PostgreSQL VIVO que a migração foi aplicada e que as 10 colunas novas de authority_removal_requests, a coluna
// work_orders.removal_tow_type e os 2 CHECKs estruturais (state ^[A-Z]{2}$ e vehicle_quantity > 0) existem de fato.
const MIGRATION = "20261211000000_m09_04a_removal_call_contract";

if (!connectionString) {
  test("leg-m09-04a drill de migração exige DATABASE_URL e banco migrado", {
    skip: "Defina DATABASE_URL, aplique as migrations e rode contra o PostgreSQL.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  test("T-08 drill migração 04a: 20261211000000_m09_04a_removal_call_contract aplicada com colunas e CHECKs", async () => {
    const client = await bootstrap(connectionString);
    try {
      const applied = await client.$queryRaw<Array<{ migration_name: string; finished_at: Date | null }>>`
        SELECT migration_name, finished_at FROM _prisma_migrations WHERE migration_name = ${MIGRATION}
      `;
      assert.equal(applied.length, 1, "a migração 04a foi aplicada (1 linha em _prisma_migrations)");
      assert.ok(applied[0].finished_at, "migração 04a finalizada (finished_at não nulo)");

      const columns = await client.$queryRaw<Array<{ column_name: string; data_type: string; numeric_precision: number | null; numeric_scale: number | null }>>`
        SELECT column_name, data_type, numeric_precision, numeric_scale
          FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'authority_removal_requests'
           AND column_name IN ('tow_type','occurrence_type','city','state','address','latitude','longitude','vehicle_quantity','vehicle_detail','authority_unit_id')
         ORDER BY column_name
      `;
      assert.equal(columns.length, 10, "as 10 colunas novas de authority_removal_requests existem");
      const column = new Map(columns.map((row) => [row.column_name, row] as const));
      for (const name of ["tow_type", "occurrence_type", "city", "state", "address"]) {
        assert.equal(column.get(name)?.data_type, "text", `${name} é TEXT`);
      }
      assert.equal(column.get("latitude")?.data_type, "numeric");
      assert.equal(Number(column.get("latitude")?.numeric_precision), 10);
      assert.equal(Number(column.get("latitude")?.numeric_scale), 7);
      assert.equal(column.get("longitude")?.data_type, "numeric");
      assert.equal(Number(column.get("longitude")?.numeric_precision), 10);
      assert.equal(Number(column.get("longitude")?.numeric_scale), 7);
      assert.equal(column.get("vehicle_quantity")?.data_type, "integer");
      assert.equal(column.get("vehicle_detail")?.data_type, "jsonb");
      assert.equal(column.get("authority_unit_id")?.data_type, "uuid");

      const workOrderColumn = await client.$queryRaw<Array<{ column_name: string; data_type: string }>>`
        SELECT column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'work_orders' AND column_name = 'removal_tow_type'
      `;
      assert.equal(workOrderColumn.length, 1, "work_orders.removal_tow_type existe");
      assert.equal(workOrderColumn[0].data_type, "text");

      const checks = await client.$queryRaw<Array<{ conname: string; definition: string }>>`
        SELECT conname, pg_get_constraintdef(oid) AS definition
          FROM pg_constraint
         WHERE conrelid = 'public.authority_removal_requests'::regclass
           AND conname IN ('authority_removal_requests_state_chk','authority_removal_requests_vehicle_quantity_chk')
         ORDER BY conname
      `;
      assert.equal(checks.length, 2, "os 2 CHECKs estruturais da 04a existem");
      const check = new Map(checks.map((row) => [row.conname, row.definition] as const));
      assert.match(check.get("authority_removal_requests_state_chk") ?? "", /\[A-Z\]\{2\}/, "CHECK state ^[A-Z]{2}$");
      assert.match(check.get("authority_removal_requests_vehicle_quantity_chk") ?? "", />\s*0/, "CHECK vehicle_quantity > 0");
    } finally {
      await client.$disconnect();
    }
  });
}

async function bootstrap(connection: string) {
  const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: connection }) });
}