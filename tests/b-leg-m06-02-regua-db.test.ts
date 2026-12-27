import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "regua-leilao-fixture-local";

test("T-P04/pending: sessão do pátio só conta pendências do seu alcance e exige impound:read", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória");
  const { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, entrar, portador } =
    await import("./helpers/users-seg-desativado-sessao.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const h = await montarSessaoReal(connectionString);
  t.after(() => desmontarSessaoReal(h));

  const org = await novaOrganizacao(h, "regua", { roleKey: "manager" });
  const { tenantId, userId, roleId } = org;
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  const permission = await ensurePermission(h.admin, "impound:read");
  const { eventId, visible, hidden } = await withTenantRls(h.admin, tenantId, async (tx) => {
    await tx.rolePermission.create({ data: { role_id: roleId, permission_id: permission.id } });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio A", address: "Rua A" } });
    const other = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio B", address: "Rua B" } });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yard.id,
      created_by: userId, updated_by: userId,
    } });
    const profile = await tx.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT",
    } });
    const seed = (yardId: string) => tx.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id: yardId, profile_id: profile.id,
      origin_authority: "Autoridade", status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 90 * 86_400_000),
      vehicle_unidentified: true, unidentified_reason: "Identificação pendente",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const visible = await seed(yard.id);
    const hidden = await seed(other.id);
    const event = await tx.auctionEvent.create({ data: {
      tenant_id: tenantId, name: "Leilão", classification: "CONSERVED",
      auction_on: new Date(Date.now() + 10 * 86_400_000),
      client_action_id: randomUUID(), created_by: userId, updated_by: userId,
    } });
    return { eventId: event.id, visible, hidden };
  });

  const session = await entrar(h, org);
  const url = `${h.baseUrl}/api/v1/auction-events/${eventId}/eligible?situation=pending`;
  const request = (suffix = "") => fetch(url + suffix, { headers: portador(session.accessToken) });
  const response = await request();
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.total, 1);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].process_id, visible.id);
  assert.equal(page.items[0].eligible, false);
  assert.ok(page.items[0].reasons.includes("owner_notice_missing"));
  assert.ok(page.items[0].reasons.includes("notification_incomplete"));
  assert.equal(page.items[0].balance_restricted, true);
  assert.equal("balance" in page.items[0], false);
  const outside = await request(`&process_id=${hidden.id}`);
  assert.equal(outside.status, 200);
  assert.deepEqual(await outside.json(), { items: [], total: 0, offset: 0, limit: 50 });

  await withTenantRls(h.admin, tenantId, (tx) => tx.userPermissionGrant.create({ data: {
    tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: "deny",
    reason: "Negação de leitura no teste", created_by: userId, updated_by: userId,
  } }));
  const denied = await request();
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.reason, "permission_required");
});
