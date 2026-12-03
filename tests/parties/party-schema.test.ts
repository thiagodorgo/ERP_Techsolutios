import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const migration=new URL("../../prisma/migrations/20261202010000_add_parties_foundation/migration.sql",import.meta.url);
test("migração é transacional, tenant-first e aplica RLS forçado às sete tabelas",async()=>{const sql=await readFile(migration,"utf8");assert.match(sql,/^BEGIN;/m);assert.match(sql,/COMMIT;\s*$/);for(const table of ["parties","party_documents","party_contacts","party_kinds","process_party_roles","party_merge_events","party_data_access_logs"]){assert.match(sql,new RegExp(`CREATE TABLE "${table}"`));assert.match(sql,new RegExp(`'${table}'`));}assert.match(sql,/ALTER TABLE %I FORCE ROW LEVEL SECURITY/);assert.match(sql,/CREATE TRIGGER "process_party_roles_snapshot_immutable" BEFORE UPDATE/);assert.match(sql,/CREATE TRIGGER "party_data_access_logs_block_mutation" BEFORE UPDATE OR DELETE/);assert.match(sql,/parties:read_personal/);});
test("papéis DRIVER e RECIPIENT são distintos na restrição estrutural",async()=>{const sql=await readFile(migration,"utf8");assert.match(sql,/'DRIVER'.*'RECIPIENT'/s);});
