import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, montarOsPatio, novaOs, novaPessoa, type MundoOsPatio } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// O `checklistId` da lista de OS no banco: sessão real e papel sem bypass de RLS. A regra, caso a caso, está em
// tests/app-vistoria-lista-caminho.test.ts; aqui se prova que a leitura das vistorias da página diz o mesmo no
// PostgreSQL e que vistoria de outra organização citando a mesma OS não conta.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("a vistoria na lista de OS exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let opened: MundoOsPatio | undefined;
  after(async () => {
    if (opened) await desmontarSessaoReal(opened.h);
  });

  test("o técnico recebe o id só onde há vistoria que ele termina; a de outra organização não conta", async () => {
    const m = (opened = await montarOsPatio(connectionString, "vistoria-lista"));
    const { admin } = m.h;
    const technician = await novaPessoa(m, ["field_technician"], "nenhum");
    const company = await novaPessoa(m, ["manager"], "empresa");
    const template = async (tenant_id: string) =>
      (await admin.checklistTemplate.create({
        data: { tenant_id, name: `Vistoria ${randomUUID().slice(0, 8)}`, type: "towing_collection", status: "published", schema: {}, published_at: new Date() },
      })).id;
    const [own, foreign] = [await template(m.org), await template(m.outraOrg)];
    const tow = await admin.serviceCatalog.create({
      data: { tenant_id: m.org, name: "Reboque", service_type: "reboque" },
    });
    const order = (title: string) =>
      novaOs(m, title, {
        status: "assigned", assigned_user_id: technician.userId, assigned_operator_id: technician.userId, checklist_id: own, service_catalog_id: tow.id,
      });
    const run = (workOrderId: string, role: string | null, status: string, tenant_id = m.org) =>
      admin.checklistRun.create({
        data: {
          tenant_id, template_id: tenant_id === m.org ? own : foreign, template_version: 1, related_entity_type: "work_order", related_entity_id: workOrderId, role, status,
          ...(status === "completed" ? { completed_at: new Date() } : {}),
        } as never,
      });
    const os = {
      open: await order("Coleta aberta"),
      delivery: await order("Coleta feita na web, entrega aberta"),
      done: await order("Coleta feita na web, sem entrega"),
      none: await order("Sem vistoria"),
      borrowed: await order("Citada por vistoria de outra organização"),
    };
    await run(os.open, "collection", "in_progress");
    await run(os.delivery, "collection", "completed");
    await run(os.delivery, "delivery", "in_progress");
    await run(os.done, "collection", "completed");
    await run(os.borrowed, "delivery", "in_progress", m.outraOrg);

    const ids = async (who: typeof technician) => {
      const response = await chamar(m, who, "/work-orders?limit=100");
      assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 300));
      const byId = new Map<string, unknown>(response.body.items.map((item: { id: string; checklistId: unknown }) => [item.id, item.checklistId]));
      return Object.fromEntries(Object.entries(os).map(([key, id]) => [key, byId.get(id)]));
    };
    assert.deepEqual(await ids(technician), { open: own, delivery: own, done: null, none: null, borrowed: null });
    assert.deepEqual(await ids(company), { open: null, delivery: null, done: null, none: null, borrowed: null });
  });
}
