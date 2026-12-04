import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const migration="20261204110000_add_external_lookup_call_application";
const sql=readFileSync(path.join(root,"prisma","migrations",migration,"migration.sql"),"utf8").replace(/\r\n/g,"\n");

test("B-LEG-M08-10C: migração aditiva é atômica e prende aplicação e reserva",()=>{
  const executable=sql.split("\n").filter((line)=>line.trim()&&!line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(),"BEGIN;"); assert.equal(executable.at(-1)?.trim(),"COMMIT;");
  assert.match(sql,/ADD COLUMN "application" TEXT/); assert.match(sql,/ADD COLUMN "contacts_added" INTEGER/); assert.match(sql,/ADD COLUMN "reservation_id" UUID/);
  assert.match(sql,/ADD COLUMN "process_id" UUID/); assert.match(sql,/NOT VALID/); assert.match(sql,/external_lookup_calls_answered_reservation_uq/);
});
