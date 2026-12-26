import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

test("T-04a-12: índices de faturamento têm definição integral", async () => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    const rows = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN ('process_charges_tenant_settled_process_idx', 'process_charges_tenant_kind_ref_process_idx')`;
    const normalize = (value: string) => value.replace(/"/g, "").replace(/\s+/g, " ").trim();
    const definitions = new Map(rows.map((row) => [row.indexname, normalize(row.indexdef)]));
    assert.equal(definitions.size, 2);
    assert.equal(definitions.get("process_charges_tenant_settled_process_idx"), "CREATE INDEX process_charges_tenant_settled_process_idx ON public.process_charges USING btree (tenant_id, settled_at, process_id) WHERE (settled_at IS NOT NULL)");
    assert.equal(definitions.get("process_charges_tenant_kind_ref_process_idx"), "CREATE INDEX process_charges_tenant_kind_ref_process_idx ON public.process_charges USING btree (tenant_id, kind, ref_date, process_id) WHERE ((ref_date IS NOT NULL) AND (kind = ANY (ARRAY['DAILY'::text, 'ADJUSTMENT'::text])))".replace(/"/g, ""));
  } finally {
    await db.$disconnect();
  }
});
