import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter } from "../src/database/pg-connection.js";

const url = process.env.DATABASE_URL;
if (!url) {
  test("unicidade de área de topo exige banco", { skip: "DATABASE_URL ausente" });
} else {
  test("índice parcial impede duas áreas de topo homônimas concorrentes", async () => {
    const db = new PrismaClient({ adapter: createPgAdapter(url) });
    const slug = `f16-${randomUUID()}`;
    try {
      const tenant = await db.tenant.create({ data: { name: slug, slug } });
      const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: slug, code: slug } });
      const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: slug, address: "Rua" } });
      const create = () => db.yardArea.create({ data: { tenant_id: tenant.id, yard_id: yard.id, name: slug, kind: "AREA" } });
      const results = await Promise.allSettled([create(), create()]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected").length, 1);
      assert.equal(await db.yardArea.count({ where: { tenant_id: tenant.id, yard_id: yard.id, name: slug } }), 1);
    } finally {
      await db.$disconnect();
    }
  });
}
