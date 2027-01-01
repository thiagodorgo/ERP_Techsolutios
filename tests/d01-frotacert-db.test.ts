import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar, portador } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
const areas = ["fuel-logs", "maintenance-orders", "fines", "damages", "insurance-policies"] as const;
type Area = typeof areas[number];
if (!connectionString) {
 test("CERT-DB exige Postgres migrado", { skip: "Executar somente na janela backend-postgres." });
} else {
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
     for (const index of [0, 2]) {
      const id = rows["insurance-policies"][index];
      assert.equal((await request(`/insurance-policies/${id}/payable/installments`)).status, 200);
      assert.equal((await request(`/insurance-policies/${id}/payable/installments/preview?first_due_date=2027-02-01&installment_count=1`)).status, 200);
      assert.equal((await request(`/insurance-policies/${id}/payable/installments`, "POST", { first_due_date: "2027-02-01", installment_count: 1 })).status, 201);
      const badge = await request(`/insurance-policies/${id}/payable`);
      assert.equal(badge.status, 200);
      assert.ok(badge.body.data, "título da apólice visível inclusive sem base");
      assert.equal((await request(`/insurance-policies/${id}/payable`, "DELETE")).status, 200);
     }
     const review = await request("/insurance-policies/payable-review");
     assert.equal(review.status, 200);
     assert.ok(!review.body.needsInstallmentSchedule.some(item => item.id === outside));
    });
   }
  } finally {
   await desmontarSessaoReal(h);
  }
 });
}
