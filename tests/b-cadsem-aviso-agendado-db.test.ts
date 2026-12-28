import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

let h: SessaoRealHarness;
let tenantId: string;
let userId: string;
let headers: Record<string, string>;

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= randomUUID();
  h = await montarSessaoReal(process.env.DATABASE_URL);
  ({ tenantId } = await novaOrganizacao(h, "aviso-agendado"));
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  const user = await novoUsuario(h, tenantId, "aviso-agendado", "manager");
  userId = user.userId;
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  for (const key of ["notifications:create"]) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
      create: { role_id: role.id, permission_id: permission.id },
      update: {},
    });
  }
  const finesScreen = await ensurePermission(h.admin, "screen:fleet.fines");
  await h.admin.userPermissionGrant.create({
    data: {
      tenant_id: tenantId,
      user_id: userId,
      permission_id: finesScreen.id,
      effect: "allow",
      reason: "Liberação de Multas para a validação da fonte do aviso",
      created_by: userId,
      updated_by: userId,
    },
  });
  headers = { ...portador((await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken), "content-type": "application/json" };
});

after(async () => { if (h) await desmontarSessaoReal(h); });

function request(path: string, method = "GET", body?: unknown) {
  return fetch(`${h.baseUrl}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function seedFine(owner: string) {
  const vehicle = await h.admin.vehicle.create({ data: { tenant_id: owner, plate: "ABC1D23", model: "Viatura" } });
  return h.admin.fine.create({ data: {
    tenant_id: owner, vehicle_id: vehicle.id, numero_auto: randomUUID(), data_infracao: new Date("2026-05-11"),
    orgao: "Trânsito", valor: 20,
  } });
}

test("T-87: aviso valida o nascimento, confirma a fonte da organização e preserva o legado", async () => {
  const path = "/notifications/scheduled";
  const data = { title: "Prazo", message: "Verificar", notify_at: "2999-01-10T09:00", visibility: "private" };
  const other = await novaOrganizacao(h, "fonte-aviso");
  const foreign = await seedFine(other.tenantId);
  const own = await seedFine(tenantId);

  for (const [overrides, reason] of [
    [{ title: "" }, "title_required"], [{ message: "" }, "message_required"],
    [{ notify_at: "" }, "notify_at_required"], [{ visibility: "" }, "invalid_visibility"],
    [{ visibility: "custom", custom_recipient_ids: [] }, "custom_recipient_ids_required"],
    [{ source_type: "outro" }, "invalid_source_type"],
  ] as const) {
    const invalid = await request(path, "POST", { ...data, ...overrides });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.reason, reason);
  }
  for (const source_id of [undefined, randomUUID(), foreign.id]) {
    const invalid = await request(path, "POST", { ...data, source_type: "fine", source_id });
    assert.equal(invalid.status, 422);
    assert.equal((await invalid.json()).error.reason, "scheduled_notification_source_invalid");
  }
  assert.equal(await h.admin.scheduledNotification.count({ where: { tenant_id: tenantId } }), 0);
  const created = await request(path, "POST", { ...data, source_type: "fine", source_id: own.id });
  assert.equal(created.status, 201);
  const stored = await h.admin.scheduledNotification.findUniqueOrThrow({ where: { id: (await created.json()).data.id } });
  assert.equal(stored.source_id, own.id);

  const old = await h.admin.scheduledNotification.create({ data: {
    tenant_id: tenantId, title: "Legado", message: "Sem cadastro de origem", notify_at: new Date("2099-01-01"),
    visibility: "private", source_type: "financial_title", source_id: randomUUID(), created_by: userId,
  } });
  const filtered = await request(`${path}/central?invalid_source=true`);
  assert.equal(filtered.status, 200);
  assert.deepEqual((await filtered.json()).data.map(({ id }: { id: string }) => id), [old.id]);
  assert.equal((await request(`${path}/${old.id}`)).status, 200);
});
