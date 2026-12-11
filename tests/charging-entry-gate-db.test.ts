import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";

import { resolveTransition } from "../src/modules/impound/impound.transitions.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";

const connectionString = process.env.DATABASE_URL;

test("charging-entry-gate-db — snapshot e rota real", async (t) => {
  if (!connectionString) return t.skip("PostgreSQL fixture required");
  const client = new pg.Client({ connectionString }); await client.connect();
  try {
    const tenant = randomUUID(); const actor = randomUUID(); const profile = randomUUID(); const processId = randomUUID();
    await client.query("INSERT INTO tenants(id,name,slug) VALUES($1,'Org gate',$2)", [tenant, `m0303c-gate-${randomUUID()}`]);
    await client.query("INSERT INTO users(id,tenant_id,name,email) VALUES($1,$2,'Operador',$3)", [actor,tenant,`${randomUUID()}@example.test`]);
    await client.query("INSERT INTO jurisdiction_profiles(id,tenant_id,name,scope,entry_composition_required) VALUES($1,$2,'Perfil','PUBLIC_AGREEMENT',true)", [profile,tenant]);
    await client.query("INSERT INTO impound_processes(id,tenant_id,profile_id,vehicle_unidentified,unidentified_reason,origin_authority,status) VALUES($1,$2,$3,true,'Aguardando','Autoridade','RECEPTION')", [processId,tenant,profile]);
    const snapshot = await client.query<{ required: boolean }>("SELECT regime_entry_composition_required required FROM impound_processes WHERE id=$1", [processId]);
    assert.deepEqual(snapshot.rows, [{ required: true }]);
    const process = { status: "RECEPTION" } as any;
    assert.throws(
      () => resolveTransition(process, "ACTIVE_CUSTODY", { inspectionComplete: true, entryCompositionRequired: snapshot.rows[0]!.required, entryCompositionResolved: false }),
      (error: unknown) => error instanceof ImpoundError && error.reason === "entry_composition_missing",
    );
    await client.query("INSERT INTO charge_entry_receipts(tenant_id,actor_user_id,client_action_id,process_id,request_hash,exempt,exemption_reason,result_charge_ids) VALUES($1,$2,$3,$4,$5,true,'Isenção válida','[]')", [tenant,actor,randomUUID(),processId,"d".repeat(64)]);
    const receipt = await client.query("SELECT 1 FROM charge_entry_receipts WHERE tenant_id=$1 AND process_id=$2", [tenant,processId]);
    assert.equal(resolveTransition(process, "ACTIVE_CUSTODY", { inspectionComplete: true, entryCompositionRequired: true, entryCompositionResolved: receipt.rowCount === 1 }).to, "ACTIVE_CUSTODY");
  } finally { await client.end(); }
});
