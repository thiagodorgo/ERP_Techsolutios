import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o teste de banco");

test("FK composta de política recusa pátio de outra organização", async () => {
  const db = createPrismaClient(url);
  const tenantA = randomUUID(), tenantB = randomUUID(), yard = randomUUID(), suffix = randomUUID();
  try {
    await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'A',$3),($2::uuid,'B',$4)", tenantA, tenantB, `f18-a-${suffix}`, `f18-b-${suffix}`);
    await db.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio','Endereço')", yard, tenantB);
    await assert.rejects(db.$executeRawUnsafe("INSERT INTO commission_policies (tenant_id,name,scope,vertical,effective_from,yard_id,updated_at) VALUES ($1::uuid,'inválida','yard','field_services',now(),$2::uuid,now())", tenantA, yard), /commission_policies_yard_fkey/);
    await db.$executeRawUnsafe("INSERT INTO commission_policies (tenant_id,name,scope,vertical,effective_from,yard_id,updated_at) VALUES ($1::uuid,'válida','yard','field_services',now(),$2::uuid,now())", tenantB, yard);
    const count = await db.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*) AS count FROM commission_policies WHERE tenant_id=$1::uuid AND name='inválida'", tenantA);
    assert.equal(count[0]?.count, 0n);
  } finally {
    await db.$disconnect();
  }
});
