import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

// Drill por prefixo da 20261203120000_add_party_registry_fields. O job
// backend-postgres executa migrate deploy antes desta prova; sem DATABASE_URL,
// a bateria de memória declara skip.
const connectionString=process.env.DATABASE_URL;
if(!connectionString){test("B-LEG-M08-02 drill exige DATABASE_URL",{skip:"Executado no job backend-postgres."},()=>{});}else{
  test("20261203120000_add_party_registry_fields aplicou preferências e vigências",async()=>{
    const db=createPrismaClient(connectionString);
    try{
      const columns=await db.$queryRawUnsafe(`SELECT table_name AS "table",column_name AS "column",data_type AS "type" FROM information_schema.columns WHERE table_schema='public' AND (table_name,column_name) IN (('users','ui_preferences'),('parties','notes'),('party_documents','valid_to'),('party_kinds','ended_at')) ORDER BY 1,2`) as Array<{table:string;column:string;type:string}>;
      assert.deepEqual(columns.map(row=>[row.table,row.column,row.type]),[["parties","notes","text"],["party_documents","valid_to","timestamp with time zone"],["party_kinds","ended_at","timestamp with time zone"],["users","ui_preferences","jsonb"]]);
      const migration=await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name='20261203120000_add_party_registry_fields' AND finished_at IS NOT NULL`) as Array<{n:number}>;
      assert.equal(migration[0]?.n,1);
    }finally{await db.$disconnect();}
  });
}
