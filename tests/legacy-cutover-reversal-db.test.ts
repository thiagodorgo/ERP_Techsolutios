import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import express from "express";
import { closeServer, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const connection = process.env.DATABASE_URL;
assert.ok(connection, "DATABASE_URL obrigatória na janela PostgreSQL");
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

test("T-10B-EST-REV PostgreSQL: recusa HTTP conserva quitação, requisito, diárias, trilha e saldo", async (t) => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(connection);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  const runtime = globalThis as { prisma?: PrismaClient };
  t.after(async () => {
    try {
      if (server) await closeServer(server);
    } finally {
      if (role) delete runtime.prisma;
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  });
  role = await createEphemeralRole(admin, connection);
  runtime.prisma = role.client;
  const [
    { env }, { attachAuthenticatedActor }, { signAccessToken }, { createChargeRouter },
  ] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/charging/charge.routes.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");

  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createChargeRouter());
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { tenantId, processId, accountId, user } = await seedCustody(admin);
  const session = await admin.authSession.create({ data: {
    tenant_id: tenantId, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
  } });
  const token = await signAccessToken({
    user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["tenant_admin"], session_id: session.id,
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}`;
  const post = async (path: string, body: object) => {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: response.status, payload: await response.json() };
  };
  const paid = await post("/charges/settle", {
    account_id: accountId, payment_method: "pix", amount: "123.45", client_action_id: randomUUID(),
  });
  assert.equal(paid.status, 200, JSON.stringify(paid.payload));
  const settlementId: string = paid.payload.data.settlement.id;
  assert.ok(settlementId);

  await admin.impoundProcess.update({
    where: { id: processId }, data: { status: "RELEASE_IN_PROGRESS", frozen_at: new Date() },
  });
  const release = await admin.impoundRelease.create({ data: { tenant_id: tenantId, process_id: processId } });
  await admin.releaseRequirementCheck.create({ data: {
    tenant_id: tenantId, release_id: release.id, code: "DEBTS_SETTLED", label: "Débitos quitados",
    satisfied: true, checked_by: user.id, checked_at: new Date(),
  } });
  const batchId = randomUUID();
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'snapshot-sintetico', 'v1', 'v1', 'v1', 'archive')
    `;
    await tx.$executeRaw`
      INSERT INTO legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, phase, operational_mode, is_current, t0)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, 'lote-sintetico', ${"a".repeat(64)}, ${"b".repeat(64)},
              ${"c".repeat(40)}, 'v1', 'v1', 'BEFORE_OPEN', 'FROZEN_FOR_LOAD', true, ${new Date().toISOString()})
    `;
  });

  const reverseBody = { client_action_id: randomUUID(), reason: "Quitação lançada incorretamente" };
  const reverse = () => post(`/settlement-receipt/${settlementId}/reverse`, reverseBody);
  const before = await picture(admin, tenantId, accountId);
  assert.equal(before.balance, "123.45");
  assert.equal(await admin.processCharge.count({ where: { tenant_id: tenantId, kind: "DAILY", settled_at: { not: null } } }), 1);
  assert.equal(await admin.impoundSettlementReversal.count({ where: { tenant_id: tenantId } }), 0);
  const blocked = await reverse();
  assert.equal(blocked.status, 409, JSON.stringify(blocked.payload));
  assert.equal(blocked.payload.error.code, "CHARGE_CONFLICT");
  assert.equal(blocked.payload.error.reason, "cutover_in_progress");
  assert.deepEqual(await picture(admin, tenantId, accountId), before);

  await admin.$executeRaw`
    UPDATE legacy_cutover_states SET phase = 'AFTER_OPEN', operational_mode = 'OPEN'
    WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
  `;
  const reopened = await reverse();
  assert.equal(reopened.status, 201, JSON.stringify(reopened.payload));
  assert.equal(reopened.payload.data.reopenedChargeCount, 2);
  const after = await picture(admin, tenantId, accountId);
  assert.equal(after.balance, "0.00");
  assert.equal(await admin.releaseRequirementCheck.count({ where: {
    tenant_id: tenantId, release_id: release.id, code: "DEBTS_SETTLED", satisfied: false, checked_at: null, checked_by: null,
  } }), 1);
  assert.equal(await admin.auditLog.count({ where: {
    tenant_id: tenantId, action: "charging.settlement_reversed", entity_id: settlementId,
  } }), 1);
  const replay = await reverse();
  assert.equal(replay.status, 200, JSON.stringify(replay.payload));
  assert.deepEqual(replay.payload, { data: { ...reopened.payload.data, replayed: true } });
  assert.deepEqual(await picture(admin, tenantId, accountId), after);
});

async function seedCustody(admin: PrismaClient) {
  const { deriveBusinessDate } = await import("../src/config/business-time.js");
  const { id: tenantId } = await admin.tenant.create({ data: {
    name: "Estorno sintético", slug: `cutover-reversal-${randomUUID()}`, modules: ["patios"],
  } });
  const tenant_id = tenantId;
  const user = await admin.user.create({ data: {
    tenant_id, name: "Operador sintético", email: `cutover-${randomUUID()}@example.invalid`, status: "active",
  } });
  const operator = await admin.role.create({ data: {
    tenant_id, key: "tenant_admin", name: "Administrador de teste", scope: "tenant",
  } });
  for (const key of ["charging:settle", "charging:reverse_settlement", "screen:impound_settlement", "impound:read"]) {
    const permission = await ensurePermission(admin, key);
    await admin.rolePermission.create({ data: { role_id: operator.id, permission_id: permission.id } });
  }
  await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: operator.id } });
  await admin.userAccessScope.create({ data: {
    tenant_id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
  } });
  const account = await admin.financialAccount.create({ data: {
    tenant_id, name: "Conta de teste", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true,
  } });
  const branch = await admin.branch.create({ data: { tenant_id, name: "Filial", code: "F1" } });
  const yard = await admin.yard.create({ data: {
    tenant_id, branch_id: branch.id, name: "Pátio", address: "Endereço", financial_account_id: account.id,
  } });
  const area = await admin.yardArea.create({ data: { tenant_id, yard_id: yard.id, kind: "BLOCK", name: "Quadra" } });
  await admin.yardSpot.create({ data: { tenant_id, area_id: area.id, code: "A1" } });
  const profile = await admin.jurisdictionProfile.create({ data: {
    tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
  } });
  const enteredAt = new Date(Date.now() - 25 * 3_600_000);
  const hash = "a".repeat(64);
  // O gatilho do processo carimba o regime do perfil, como no ingresso em custódia.
  const [process] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes
      (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
       status, entered_at, custody_seq_head, custody_hash_head)
    VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', ${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Veículo sintético',
            'ACTIVE_CUSTODY', ${enteredAt}, 1, ${hash})
    RETURNING id
  `;
  assert.ok(process);
  await admin.custodyEvent.create({ data: {
    tenant_id, process_id: process.id, seq: 1, type: "STATUS_CHANGE",
    payload: { from: null, to: "IN_REMOVAL" }, occurred_at: enteredAt, prev_hash: "b".repeat(64), hash,
  } });
  await admin.$executeRaw`
    INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount)
    VALUES
      (${tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', NULL, NULL, 1, 113.90, 113.90),
      (${tenantId}::uuid, ${process.id}::uuid, 'DAILY', 1, ${deriveBusinessDate(enteredAt)}::date, 1, 9.55, 9.55)
  `;
  return { tenantId, processId: process.id, accountId: account.id, user };
}

async function picture(admin: PrismaClient, tenantId: string, accountId: string) {
  const tables = [
    "financial_titles", "financial_title_changes", "financial_entries", "impound_manual_settlements",
    "impound_manual_settlement_lines", "impound_settlement_reversals", "yard_spots", "process_charges",
    "impound_processes", "impound_releases", "release_requirement_checks", "custody_events", "audit_logs",
  ];
  const rows = await Promise.all(tables.map(async (table) => {
    const [row] = await admin.$queryRawUnsafe<Array<{ rows: string }>>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb)::text AS rows
       FROM ${table} t WHERE t.tenant_id = $1::uuid`,
      tenantId,
    );
    return [table, row!.rows] as const;
  }));
  const [money] = await admin.$queryRaw<Array<{ balance: string }>>`
    SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::text AS balance
    FROM financial_entries WHERE tenant_id = ${tenantId}::uuid AND account_id = ${accountId}::uuid AND deleted_at IS NULL
  `;
  return { rows: Object.fromEntries(rows), balance: money!.balance };
}
