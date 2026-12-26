import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { ensurePermission } from "./helpers/db-permissions.js";

async function fixture() {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const suffix = randomUUID().slice(0, 8);
  const tenant = await db.tenant.create({ data: { name: `Transição ${suffix}`, slug: `transicao-${suffix}` } });
  const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: "01" } });
  const vehicle = await db.providerVehicle.create({ data: { tenant_id: tenant.id, branch_id: branch.id, plate: "ABC1234", kind: "RAMPA" } });
  const batch = await db.legacyImportBatch.create({ data: { tenant_id: tenant.id, source_snapshot: "fixture", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive" } });
  await db.legacyRecordMap.create({ data: { tenant_id: tenant.id, source_system: "patio_legacy", source_table: "reboques", source_key: "1", source_key_normalized: "1", target_model: "ProviderVehicle", target_id: vehicle.id, relation_type: "1:1", import_batch_id: batch.id } });
  const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Operador", email: `${suffix}@example.invalid` } });
  await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
  // Papel próprio da organização: o teste não depende da semeadura dos papéis globais.
  const role = await db.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
  const permission = await ensurePermission(db as never, "provider_vehicles:update");
  await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
  await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
  const authorizations = [{ va_id: "1", va_empresa: "8", va_placa_reboque: "ABC1234", va_liberado_ate: "2099-01-01", va_apagado: "N" }];
  return { db, tenant, branch, vehicle, user, authorizations, mapping: { "8": branch.id } };
}

test("T-02 lista mede, classifica e não grava", async () => {
  const { listTransition, lockTransition } = await import("../scripts/reboques-sem-autorizacao.js");
  const f = await fixture();
  try {
    const result = await listTransition(f.db, f.tenant.id, f.authorizations, f.mapping);
    assert.deepEqual(result.rows.map((r) => [r.id, r.group]), [[f.vehicle.id, "RECUPERAR"]]);
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until, null);
    assert.equal(await f.db.auditLog.count({ where: { tenant_id: f.tenant.id } }), 0);
    await assert.rejects(() => listTransition(f.db, f.tenant.id, f.authorizations, { "8": randomUUID() }));
    const [{ banco }] = await f.db.$queryRaw<Array<{ banco: string }>>`SELECT current_database() AS banco`;
    assert.equal(await lockTransition(f.db, "depois", banco, f.tenant.id), "NAO_MEDIU");
    assert.equal(await lockTransition(f.db, "migrado", `${banco}-errado`, f.tenant.id, f.authorizations, f.mapping), "NAO_MEDIU");
    assert.equal(await lockTransition(f.db, "migrado", banco, f.tenant.id, f.authorizations, f.mapping), "PENDENTE");
    const oldFile = join(tmpdir(), `b-fecha-${f.tenant.id}-legado.json`);
    const mapFile = join(tmpdir(), `b-fecha-${f.tenant.id}-de-para.json`);
    writeFileSync(oldFile, JSON.stringify(f.authorizations));
    writeFileSync(mapFile, JSON.stringify(f.mapping));
    console.log(`ARQUIVOS-TESTE ${oldFile} ${mapFile}`);
    const cli = spawnSync(process.execPath, ["--import", "tsx", "scripts/reboques-sem-autorizacao.ts", "--lista", "--organizacao", f.tenant.id, "--legado", oldFile, "--de-para", mapFile], { encoding: "utf8" });
    assert.equal(cli.status, 1, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).rows[0].group, "RECUPERAR");
    const simulation = spawnSync(process.execPath, ["--import", "tsx", "scripts/reboques-sem-autorizacao.ts", "--aplicar", "--organizacao", f.tenant.id, "--legado", oldFile, "--de-para", mapFile], { encoding: "utf8" });
    assert.equal(simulation.status, 1, simulation.stderr);
    assert.equal(JSON.parse(simulation.stdout).rows[0].group, "RECUPERAR");
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until, null);
    const missingOperator = spawnSync(process.execPath, ["--import", "tsx", "scripts/reboques-sem-autorizacao.ts", "--aplicar", "--gravar", "--organizacao", f.tenant.id, "--legado", oldFile, "--de-para", mapFile, "--autorizacao", "aprovação"], { encoding: "utf8" });
    assert.equal(missingOperator.status, 2);
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until, null);
    const missingMap = spawnSync(process.execPath, ["--import", "tsx", "scripts/reboques-sem-autorizacao.ts", "--lista", "--organizacao", f.tenant.id, "--legado", oldFile], { encoding: "utf8" });
    assert.equal(missingMap.status, 2);
  } finally { await f.db.$disconnect(); }
});

test("T-03 aplicação exige operador autorizado, registra auditoria e não sobrescreve data", async () => {
  const { applyTransition } = await import("../scripts/reboques-sem-autorizacao.js");
  const f = await fixture();
  try {
    const request = { tenantId: f.tenant.id, operatorId: f.user.id, authorization: "aprovação para recuperação", authorizations: f.authorizations, mapping: f.mapping };
    await assert.rejects(() => applyTransition(f.db, { ...request, operatorId: randomUUID() }));
    const otherUser = await f.db.user.create({ data: { tenant_id: f.tenant.id, name: "Sem alcance", email: `${randomUUID()}@example.invalid` } });
    const role = await f.db.role.findFirstOrThrow({ where: { key: "tenant_admin", tenant_id: f.tenant.id } });
    await f.db.userRoleAssignment.create({ data: { tenant_id: f.tenant.id, user_id: otherUser.id, role_id: role.id } });
    await assert.rejects(() => applyTransition(f.db, { ...request, operatorId: otherUser.id }), /reboque_fora_do_alcance/);
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until, null);
    assert.equal(await f.db.auditLog.count({ where: { tenant_id: f.tenant.id } }), 0);
    assert.equal(await applyTransition(f.db, request), 1);
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until?.toISOString().slice(0, 10), "2099-01-01");
    const audit = await f.db.auditLog.findMany({ where: { tenant_id: f.tenant.id, action: "provider_vehicle.authorization_recovered" } });
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.actor_user_id, f.user.id);
    await f.db.providerVehicle.update({ where: { id: f.vehicle.id }, data: { authorized_until: new Date("2098-01-01T00:00:00.000Z") } });
    assert.equal(await applyTransition(f.db, request), 0);
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until?.toISOString().slice(0, 10), "2098-01-01");
    assert.equal(await f.db.auditLog.count({ where: { tenant_id: f.tenant.id, action: "provider_vehicle.authorization_recovered" } }), 1);
  } finally { await f.db.$disconnect(); }
});

test("T-03 falha da auditoria desfaz toda a recuperação", async () => {
  const { applyTransition } = await import("../scripts/reboques-sem-autorizacao.js");
  const f = await fixture();
  // A restrição afeta somente a organização sintética desta rodada; a transação do produto deve voltar inteira.
  assert.match(f.tenant.id, /^[0-9a-f-]{36}$/i);
  let installed = false;
  try {
    await f.db.$executeRawUnsafe(`ALTER TABLE audit_logs ADD CONSTRAINT b_fecha_reboque_audit_test CHECK (tenant_id <> '${f.tenant.id}'::uuid OR action <> 'provider_vehicle.authorization_recovered') NOT VALID`);
    installed = true;
    await assert.rejects(() => applyTransition(f.db, {
      tenantId: f.tenant.id, operatorId: f.user.id, authorization: "aprovação para recuperação",
      authorizations: f.authorizations, mapping: f.mapping,
    }), /b_fecha_reboque_audit_test/);
    assert.equal((await f.db.providerVehicle.findUniqueOrThrow({ where: { id: f.vehicle.id } })).authorized_until, null);
    assert.equal(await f.db.auditLog.count({ where: { tenant_id: f.tenant.id, action: "provider_vehicle.authorization_recovered" } }), 0);
  } finally {
    if (installed) await f.db.$executeRaw`ALTER TABLE audit_logs DROP CONSTRAINT b_fecha_reboque_audit_test`;
    await f.db.$disconnect();
  }
});
