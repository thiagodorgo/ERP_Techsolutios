import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar, portador } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
const areas = ["fuel-logs", "maintenance-orders", "fines", "damages", "insurance-policies"] as const;
type Area = typeof areas[number];
if (!connectionString) {
 test("CERT-DB exige Postgres migrado", { skip: "Executar somente na janela backend-postgres." });
} else {
 // Antes de carregar os módulos: sem isto o serviço cai no repositório em memória.
 process.env.CORE_SAAS_PERSISTENCE = "prisma";
 test("CERT-DB perfis de pátio: lista, total, detalhe, edição e dinheiro pelo veículo", async t => {
  const h = await montarSessaoReal(connectionString);
  const { tenantId } = await novaOrganizacao(h, "frota-cert");
  const rows: Record<Area, string[]> = { "fuel-logs": [], "maintenance-orders": [], fines: [], damages: [], "insurance-policies": [] };
  try {
   await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
   const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "CERT" } });
   const yards = await Promise.all(["A", "B"].map(name => h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name, address: "Endereço sintético" } })));
   const now = new Date("2027-01-01T12:00:00Z");
   let serial = 0;
   for (const base_yard_id of [yards[0]!.id, yards[1]!.id, null]) {
    const vehicle = await h.admin.vehicle.create({ data: { tenant_id: tenantId, base_yard_id, plate: `CRT${1000 + serial++}`, model: "Guincho" } });
    const base = { tenant_id: tenantId, vehicle_id: vehicle.id };
    rows["fuel-logs"].push((await h.admin.fuelLog.create({ data: { ...base, fueled_at: now, liters: 10, total_value: 50, odometer: 1000 } })).id);
    rows["maintenance-orders"].push((await h.admin.maintenanceOrder.create({ data: { ...base, type: "preventiva", scheduled_for: now, description: "Inspeção" } })).id);
    rows.fines.push((await h.admin.fine.create({ data: { ...base, numero_auto: randomUUID(), data_infracao: now, orgao: "Órgão sintético", valor: 100 } })).id);
    rows.damages.push((await h.admin.damage.create({ data: { ...base, data: now, gravidade: "leve", descricao: "Risco", discount_status: "no_driver" } })).id);
    rows["insurance-policies"].push((await h.admin.insurancePolicy.create({ data: { ...base, seguradora: "Seguradora", numero_apolice: randomUUID(), vigencia_inicio: now, vigencia_fim: new Date("2028-01-01"), valor: 100, cobertura: "Colisão" } })).id);
   }
   for (const role of ["tenant_admin", "manager", "finance"] as const) {
    const user = await novoUsuario(h, tenantId, `cert-${role}`, role);
    if (role !== "manager") {
     // As portas do dinheiro são medidas pelo alcance: as chaves financeiras do perfil real entram na fixture.
     const { id: role_id } = (await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: role } }));
     for (const key of ["financial_titles:read", "financial_titles:create", "financial_titles:update"]) {
      const permission_id = (await ensurePermission(h.admin, key)).id;
      await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id, permission_id } }, update: {}, create: { role_id, permission_id } });
     }
    }
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "YARD", yard_id: yards[0]!.id, created_by: user.userId, updated_by: user.userId } });
    const session = await entrar(h, { tenantId, email: user.email, password: user.password });
    const headers = { ...portador(session.accessToken), "content-type": "application/json" };
    const request = async (path: string, method = "GET", body?: unknown) => {
     const response = await fetch(`${h.baseUrl}/api/v1${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
     return { status: response.status, body: await response.json() as { items: Array<{ id: string }>; pagination: { total: number }; data: unknown; needsInstallmentSchedule: Array<{ id: string }> } };
    };
    for (const area of areas) await t.test(`${role} ${area}: próprio e sem base; outro não aparece nem muda`, async () => {
     const allowed = role === "tenant_admin" || (role === "manager" ? !["fines", "insurance-policies"].includes(area) : area !== "damages");
     const list = await request(`/${area}?limit=100`);
     assert.equal(list.status, allowed ? 200 : 403);
     if (allowed) {
      assert.deepEqual(list.body.items.map(item => item.id).sort(), [rows[area][0], rows[area][2]].sort());
      assert.equal(list.body.pagination.total, 2);
      for (const index of [0, 2]) assert.equal((await request(`/${area}/${rows[area][index]}`)).status, 200);
     }
     assert.equal((await request(`/${area}/${rows[area][1]}`)).status, allowed ? 404 : 403);
     const snapshots = async () => ({
      fuel: await h.admin.fuelLog.findMany({ where: { tenant_id: tenantId } }),
      maintenance: await h.admin.maintenanceOrder.findMany({ where: { tenant_id: tenantId } }),
      fines: await h.admin.fine.findMany({ where: { tenant_id: tenantId } }),
      damages: await h.admin.damage.findMany({ where: { tenant_id: tenantId } }),
      insurance: await h.admin.insurancePolicy.findMany({ where: { tenant_id: tenantId } }),
     });
     const before = await snapshots();
     const patches: Record<Area, unknown> = {
      "fuel-logs": { notes: "Alteração" }, "maintenance-orders": { description: "Alteração" },
      fines: { orgao: "Alteração" }, damages: { descricao: "Alteração" }, "insurance-policies": { seguradora: "Alteração" },
     };
     assert.equal((await request(`/${area}/${rows[area][1]}`, "PATCH", patches[area])).status, allowed ? 404 : 403);
     assert.deepEqual(await snapshots(), before, "recusa não altera registros");
    });
    if (role !== "manager") await t.test(`${role} seguros: todas as portas financeiras usam o mesmo recorte`, async () => {
     const outside = rows["insurance-policies"][1];
     const before = await h.admin.financialTitle.findMany({ where: { tenant_id: tenantId } });
     for (const [method, suffix, body] of [
      ["GET", "/payable", undefined], ["DELETE", "/payable", undefined],
      ["POST", "/payable", { amount: 100, due_date: "2027-02-01" }],
      ["GET", "/payable/installments", undefined],
      ["GET", "/payable/installments/preview?first_due_date=2027-02-01&installment_count=1", undefined],
      ["POST", "/payable/installments", { first_due_date: "2027-02-01", installment_count: 1 }],
     ] as const) assert.equal((await request(`/insurance-policies/${outside}${suffix}`, method, body)).status, 404, `${method} ${suffix}`);
     assert.deepEqual(await h.admin.financialTitle.findMany({ where: { tenant_id: tenantId } }), before);
     // Viatura sem base: a apólice aparece, mas a conta dela não tem pátio e é só de quem vê a empresa inteira.
     const semBase = `/insurance-policies/${rows["insurance-policies"][2]}`;
     const lancada = await h.admin.financialTitle.create({ data: {
      tenant_id: tenantId, direction: "payable", party_type: "other", party_name: "Seguradora", description: "Seguro", amount: 100,
      issue_date: now, due_date: now, status: "open", competencia: "2027-01", source_type: "insurance_policy",
      source_id: rows["insurance-policies"][2], source_installment: 1,
     } });
     assert.equal((await request(`${semBase}/payable`)).body.data, null);
     assert.equal((await request(`${semBase}/payable/installments`)).status, 404);
     assert.equal((await request(`${semBase}/payable`, "DELETE")).status, 404);
     assert.equal((await request(semBase, "PATCH", { status: "cancelada" })).status, 404);
     assert.equal((await h.admin.financialTitle.findUniqueOrThrow({ where: { id: lancada.id } })).deleted_at, null);
     // Ter lançado a conta e cadastrado a apólice não abre a conta sem pátio.
     await h.admin.financialTitle.update({ where: { id: lancada.id }, data: { created_by: user.userId } });
     await h.admin.insurancePolicy.update({ where: { id: lancada.source_id! }, data: { created_by: user.userId } });
     assert.equal((await request(`${semBase}/payable`)).body.data, null);
     assert.equal((await request(`${semBase}/payable/installments`)).status, 404);
     assert.equal((await request(`${semBase}/payable`, "DELETE")).status, 404);
     assert.equal((await request(semBase, "PATCH", { status: "cancelada" })).status, 404);
     assert.equal((await h.admin.financialTitle.findUniqueOrThrow({ where: { id: lancada.id } })).deleted_at, null);
     await h.admin.insurancePolicy.update({ where: { id: lancada.source_id! }, data: { created_by: null } });
     await h.admin.financialTitle.delete({ where: { id: lancada.id } });
     assert.equal((await request(`${semBase}/payable`, "POST", { amount: 100, due_date: "2027-02-01", party_type: "other", party_name: "Seguradora" })).status, 404);
     assert.equal(await h.admin.financialTitle.count({ where: { tenant_id: tenantId, source_id: lancada.source_id! } }), 0);
     assert.equal((await request(`${semBase}/payable/installments`, "POST", { first_due_date: "2027-02-01", installment_count: 1 })).status, 404);
     // Vigência anterior ao cadastro da base: vale a base de hoje.
     if (role === "finance") await h.admin.insurancePolicy.update({ where: { id: rows["insurance-policies"][0]! }, data: { vigencia_inicio: new Date("2026-02-01") } });
     for (const index of [0]) {
      const id = rows["insurance-policies"][index];
      assert.equal((await request(`/insurance-policies/${id}/payable/installments`)).status, 200);
      assert.equal((await request(`/insurance-policies/${id}/payable/installments/preview?first_due_date=2027-02-01&installment_count=1`)).status, 200);
      assert.equal((await request(`/insurance-policies/${id}/payable/installments`, "POST", { first_due_date: "2027-02-01", installment_count: 1 })).status, 201);
      const badge = await request(`/insurance-policies/${id}/payable`);
      assert.equal(badge.status, 200);
      assert.ok(badge.body.data, "título da apólice visível");
      assert.equal((await request(`/insurance-policies/${id}/payable`, "DELETE")).status, 200);
      assert.equal((await request(`/insurance-policies/${id}/payable`, "POST", { amount: 100, due_date: "2027-02-01", party_type: "other", party_name: "Seguradora" })).status, 201);
      assert.equal((await request(`/insurance-policies/${id}/payable`, "DELETE")).status, 200);
     }
     const review = await request("/insurance-policies/payable-review");
     assert.equal(review.status, 200);
     const naLista = review.body.needsInstallmentSchedule.map(item => item.id);
     for (const id of [outside, rows["insurance-policies"][2]]) assert.ok(!naLista.includes(id!));
    });
   }
  } finally {
   await desmontarSessaoReal(h);
  }
 });
}
