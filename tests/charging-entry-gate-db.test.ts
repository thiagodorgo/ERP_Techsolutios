import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;

test("charging-entry-gate-db — T-32 passa pela rota real de transição", async (t) => {
  if (!connectionString) return t.skip("PostgreSQL fixture required");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const prisma = createPrismaClient(connectionString);
  (globalThis as { prisma?: unknown }).prisma = prisma;
  const client = new pg.Client({ connectionString });
  await client.connect();
  let server: Server | undefined;
  try {
    const tenant = randomUUID();
    const actor = randomUUID();
    const profile = randomUUID();
    const processId = randomUUID();
    const inspectionId = randomUUID();
    await client.query("INSERT INTO tenants(id,name,slug) VALUES($1,'Org gate',$2)", [tenant, `m0303c-gate-${randomUUID()}`]);
    await client.query("INSERT INTO users(id,tenant_id,name,email) VALUES($1,$2,'Operador',$3)", [actor, tenant, `${randomUUID()}@example.test`]);
    await client.query("INSERT INTO user_access_scopes(tenant_id,user_id,scope_type,created_by,updated_by) VALUES($1,$2,'ORGANIZATION',$2,$2)", [tenant, actor]);
    await client.query(
      "INSERT INTO jurisdiction_profiles(id,tenant_id,name,scope,entry_composition_required,required_photo_sets) VALUES($1,$2,'Perfil','PUBLIC_AGREEMENT',true,$3::jsonb)",
      [profile, tenant, JSON.stringify(["FRONT"])],
    );
    await client.query(
      "INSERT INTO impound_processes(id,tenant_id,profile_id,vehicle_unidentified,unidentified_reason,origin_authority,status) VALUES($1,$2,$3,true,'Aguardando','Autoridade','RECEPTION')",
      [processId, tenant, profile],
    );
    await client.query(
      "INSERT INTO impound_intake_inspections(id,tenant_id,process_id,inspected_at,bodywork_state,paint_state,tires_state,internal_objects,missing_equipment,signature_status,completed_at,completed_by) VALUES($1,$2,$3,now(),'OK','OK','OK','Nenhum','Nenhum','ABSENT',now(),$4)",
      [inspectionId, tenant, processId, actor],
    );
    await client.query(
      "INSERT INTO attachments(tenant_id,entity_type,entity_id,file_url,status,metadata,uploaded_by) VALUES($1,'impound_intake_inspection',$2,'opaque-fixture','stored',$3::jsonb,$4)",
      [tenant, inspectionId, JSON.stringify({ stage: "ENTRY", position: "FRONT" }), actor],
    );

    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json",
      "x-tenant-id": tenant,
      "x-user-id": actor,
      "x-role": "tenant_admin",
      "x-permissions": "impound:transition,impound:receive",
    };
    const confirmed = await fetch(`${base}/api/v1/impound-processes/${processId}/reception-documents/confirm`, {
      method: "POST", headers, body: JSON.stringify({ paper: ["trv"], version: 0 }),
    });
    assert.equal(confirmed.status, 200, await confirmed.text());

    const transition = () => fetch(`${base}/api/v1/impound-processes/${processId}/transitions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ to: "ACTIVE_CUSTODY" }),
    });

    const blocked = await transition();
    const blockedBody = await blocked.json() as any;
    assert.equal(blocked.status, 409, JSON.stringify(blockedBody));
    assert.equal(blockedBody.error.reason, "entry_composition_missing");

    await client.query(
      "INSERT INTO charge_entry_receipts(tenant_id,actor_user_id,client_action_id,process_id,request_hash,exempt,exemption_reason,result_charge_ids) VALUES($1,$2,$3,$4,$5,true,'Isenção válida','[]')",
      [tenant, actor, randomUUID(), processId, "d".repeat(64)],
    );
    const allowed = await transition();
    const allowedBody = await allowed.json() as any;
    assert.equal(allowed.status, 200, JSON.stringify(allowedBody));
    assert.equal(allowedBody.data.status, "ACTIVE_CUSTODY");
  } finally {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await client.end();
    await prisma.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  }
});
