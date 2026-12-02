import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

// Drill por prefixo da 20261202010000_add_parties_foundation. O job backend-postgres
// executa migrate deploy antes desta prova; sem DATABASE_URL a bateria de memória declara skip.
const connectionString=process.env.DATABASE_URL;
if(!connectionString){test("B-LEG-M08-01 drill exige DATABASE_URL",{skip:"Executado no job backend-postgres."},()=>{});}else{
  test("20261202010000_add_parties_foundation aplicou sete tabelas com RLS forçado",async()=>{
    const [{PrismaPg},{PrismaClient}]=await Promise.all([import("@prisma/adapter-pg"),import("@prisma/client")]);
    const db=new PrismaClient({adapter:new PrismaPg({connectionString})});
    try{const tables=["parties","party_documents","party_contacts","party_kinds","process_party_roles","party_merge_events","party_data_access_logs"];
      const rows=await db.$queryRawUnsafe(`SELECT c.relname AS name,c.relforcerowsecurity AS forced,(SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY 1`,tables) as Array<{name:string;forced:boolean;policies:number}>;
      assert.deepEqual(rows.map(r=>r.name),[...tables].sort());assert.ok(rows.every(r=>r.forced&&r.policies===1));
      const migration=await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name='20261202010000_add_parties_foundation' AND finished_at IS NOT NULL`) as Array<{n:number}>;assert.equal(migration[0]?.n,1);
    }finally{await db.$disconnect();}
  });
}
