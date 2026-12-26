import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario } from "./helpers/users-seg-desativado-sessao.js";

// T-72: a rota real responde 422 e não deixa edital nem evento de custódia.
test("edital incompleto não grava pela rota", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  try {
    const { tenantId } = await novaOrganizacao(h, "edital-f23");
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const user = await novoUsuario(h, tenantId, "edital", "manager");
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
    for (const key of ["auction:manage", "impound:transition"]) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
    const profile = await h.admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: ["FRONT"] } });
    const processId = randomUUID();
    await h.admin.$executeRaw`INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head) VALUES (${processId}::uuid, ${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Sem placa', 'AUCTION_ELIGIBLE', now(), 0, NULL)`;
    const session = await entrar(h, { tenantId, email: user.email, password: user.password });
    const base = { round_number: 1, edict_reference: "EDITAL-1", classification: "CONSERVED", published_at: "2026-01-01", business_days: 15 };
    const path = `/api/v1/impound-processes/${processId}/auction/edicts`;
    for (const [field, value, reason] of [["classification", "", "edict_incomplete"], ["published_at", "", "edict_incomplete"], ["business_days", "", "edict_incomplete"], ["business_days", 14, "edict_period_too_short"]] as const) {
      const result = await requestJson(h.baseUrl, path, { method: "POST", headers: { authorization: `Bearer ${session.accessToken}` }, body: { ...base, [field]: value } });
      assert.equal(result.status, 422);
      assert.equal(result.body.error?.reason, reason);
      const rows = await h.admin.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM auction_edicts WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid`;
      const events = await h.admin.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM custody_events WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid`;
      assert.equal(rows[0]?.count, 0n);
      assert.equal(events[0]?.count, 0n);
    }
  } finally {
    await desmontarSessaoReal(h);
  }
});
