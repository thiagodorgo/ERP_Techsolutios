import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, montarOsPatio, novaPessoa, type MundoOsPatio, type Pessoa } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// F21 (T-68, CA-F21-2) — publicar o modelo e dizer onde ele vale é um ato só, e a regra segue o pátio de quem a declara.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("F21 (aplicabilidade) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Corpo = Record<string, unknown>;
  type Mundo = MundoOsPatio & { doPatio: Pessoa; daEmpresa: Pessoa; semAlcance: Pessoa; campo: Pessoa; operador: Pessoa };
  let mundoPromise: Promise<Mundo> | undefined;
  const mundo = () => (mundoPromise ??= montar());
  let aberto: MundoOsPatio | undefined;
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (aberto) await desmontarSessaoReal(aberto.h);
  });

  async function montar(): Promise<Mundo> {
    const m = (aberto = await montarOsPatio(connectionString!, "f21-regra"));
    return {
      ...m,
      doPatio: await novaPessoa(m, ["tenant_admin"], { patios: [m.p1] }),
      daEmpresa: await novaPessoa(m, ["tenant_admin"], "empresa"),
      semAlcance: await novaPessoa(m, ["tenant_admin"], "nenhum"),
      campo: await novaPessoa(m, ["field_technician"], { patios: [m.p1] }),
      operador: await novaPessoa(m, ["operator"], { patios: [m.p1] }),
    };
  }

  const BASE = "/tenant/checklists";
  const REGRAS = `${BASE}/applicability`;
  const entrada = (vehicleInspectionType: string, extra: Corpo = {}): Corpo => ({ role: "custody_yard", vehicleInspectionType, ...extra });

  async function rascunho(m: Mundo): Promise<{ id: string; updatedAt: string }> {
    const r = await chamar(m, m.daEmpresa, BASE, "POST", {
      name: `Vistoria ${randomUUID()}`, type: "custom", schema: {}, components: [{ type: "observation", label: "Observação", required: false }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data;
  }
  const publicar = (m: Mundo, quem: Pessoa, modelo: { id: string; updatedAt: string }, applicability?: readonly Corpo[]) =>
    chamar(m, quem, `${BASE}/${modelo.id}/publish`, "POST", { expectedUpdatedAt: modelo.updatedAt, ...(applicability ? { applicability } : {}) });
  async function fotografia(m: Mundo): Promise<string> {
    const linhas: unknown[] = [];
    for (const tabela of ["checklist_templates", "checklist_applicability_rules"]) {
      linhas.push(await m.h.admin.$queryRawUnsafe(`SELECT to_jsonb(t) AS linha FROM "${tabela}" t WHERE tenant_id = $1::uuid ORDER BY id`, m.org));
    }
    return JSON.stringify(linhas);
  }
  async function recusa(m: Mundo, pedido: () => ReturnType<typeof chamar>, status: number, reason: string): Promise<void> {
    const antes = await fotografia(m);
    const r = await pedido();
    assert.equal(r.status, status, JSON.stringify(r.body));
    assert.equal(r.body.error.reason, reason);
    assert.equal(await fotografia(m), antes, "a recusa não grava nada");
  }

  test("T-68a publicação e aplicabilidade entram juntas; na recusa, nada muda", async () => {
    const m = await mundo();
    const primeiro = await rascunho(m);
    await recusa(m, () => publicar(m, m.daEmpresa, primeiro), 422, "applicability_incomplete");
    await recusa(m, () => publicar(m, m.daEmpresa, primeiro, [{ role: "custody_yard" }]), 422, "applicability_incomplete");
    // A 1ª regra já foi inserida quando a chave estrangeira recusa a 2ª: só a transação única a desfaz.
    await recusa(m, () => publicar(m, m.daEmpresa, primeiro, [entrada("TRAILER"), entrada("TRAILER", { yardId: randomUUID() })]), 404, "yard_not_found");
    const patioDeFora = (await m.h.admin.yard.findFirstOrThrow({ where: { tenant_id: m.outraOrg } })).id;
    await recusa(m, () => publicar(m, m.daEmpresa, primeiro, [entrada("TRAILER", { yardId: patioDeFora })]), 404, "yard_not_found");

    const ok = await publicar(m, m.daEmpresa, primeiro, [entrada("TRAILER")]);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const [regra] = await m.h.admin.checklistApplicabilityRule.findMany({ where: { tenant_id: m.org, template_id: primeiro.id } });
    assert.equal(regra?.vehicle_inspection_type, "TRAILER");
    assert.equal(regra?.created_by, m.daEmpresa.userId);

    const segundo = await rascunho(m);
    await recusa(m, () => publicar(m, m.daEmpresa, segundo, [entrada("TRUCK"), entrada("TRAILER")]), 409, "applicability_bucket_conflict");
    // Republicar o mesmo modelo não conflita com a regra dele.
    assert.equal((await publicar(m, m.daEmpresa, ok.body.data, [entrada("TRAILER")])).status, 200);
  });

  test("T-68b as rotas da regra pedem a permissão do modelo e só aceitam modelo publicado", async () => {
    const m = await mundo();
    const modelo = await rascunho(m);
    const regra = { ...entrada("TRUCK"), templateId: modelo.id };
    const portas = [["GET", REGRAS, undefined], ["POST", REGRAS, regra], ["PATCH", `${REGRAS}/${randomUUID()}`, { isActive: false }]] as const;
    // O operador não tem permissão nenhuma do modelo; o técnico de campo tem só a de leitura (RBAC_MATRIX).
    for (const [metodo, caminho, corpo] of portas) {
      assert.equal((await chamar(m, m.operador, caminho, metodo, corpo)).status, 403, `sem o modelo: ${metodo} ${caminho}`);
      assert.equal((await chamar(m, m.campo, caminho, metodo, corpo)).status, metodo === "GET" ? 200 : 403, `só leitura: ${metodo} ${caminho}`);
    }
    await recusa(m, () => chamar(m, m.daEmpresa, REGRAS, "POST", regra), 422, "template_not_published");
    await recusa(m, () => chamar(m, m.daEmpresa, REGRAS, "POST", entrada("TRUCK")), 422, "applicability_incomplete");
    await recusa(m, () => chamar(m, m.daEmpresa, REGRAS, "POST", { ...regra, templateId: randomUUID() }), 404, "checklist_not_found");

    assert.equal((await publicar(m, m.daEmpresa, modelo, [entrada("TRUCK")])).status, 200);
    const saida = await chamar(m, m.daEmpresa, REGRAS, "POST", { ...regra, role: "custody_exit" });
    assert.equal(saida.status, 201, JSON.stringify(saida.body));
    assert.deepEqual(Object.keys(saida.body.data).sort(), ["customerId", "id", "isActive", "role", "serviceCatalogId", "serviceType", "templateId", "vehicleInspectionType", "yardId"]);

    // Duas pessoas tirando as duas últimas regras ao mesmo tempo: uma fica.
    const regras = await m.h.admin.checklistApplicabilityRule.findMany({ where: { tenant_id: m.org, template_id: modelo.id, is_active: true } });
    assert.equal(regras.length, 2);
    const tiradas = await Promise.all(regras.map(({ id }) => chamar(m, m.daEmpresa, `${REGRAS}/${id}`, "PATCH", { isActive: false })));
    assert.deepEqual(tiradas.map((r) => r.status).sort(), [200, 422], JSON.stringify(tiradas.map((r) => r.body)));

    // Regra de modelo fora de uso não volta a valer.
    const parada = (await m.h.admin.checklistApplicabilityRule.findFirstOrThrow({ where: { tenant_id: m.org, template_id: modelo.id, is_active: false } })).id;
    await m.h.admin.checklistTemplate.updateMany({ where: { tenant_id: m.org, id: modelo.id }, data: { status: "inactive" } });
    await recusa(m, () => chamar(m, m.daEmpresa, `${REGRAS}/${parada}`, "PATCH", { isActive: true }), 422, "template_not_published");
  });

  test("T-68c a regra segue o pátio: o alheio responde como o inexistente, e a de todos pede a organização inteira", async () => {
    const m = await mundo();
    const modelo = await rascunho(m);
    await recusa(m, () => publicar(m, m.doPatio, modelo, [entrada("CAR")]), 403, "applicability_organization_scope_required");
    await recusa(m, () => publicar(m, m.doPatio, modelo, [entrada("CAR", { yardId: m.p1 }), entrada("CAR", { yardId: m.p2 })]), 404, "yard_not_found");
    assert.equal((await publicar(m, m.doPatio, modelo, [entrada("CAR", { yardId: m.p1 })])).status, 200);

    const criar = async (quem: Pessoa, extra: Corpo) => chamar(m, quem, REGRAS, "POST", { ...entrada("CAR", extra), templateId: modelo.id });
    const doOutro = await criar(m.daEmpresa, { yardId: m.p2 });
    assert.equal(doOutro.status, 201, JSON.stringify(doOutro.body));
    // O administrador sem alcance gravado vê a organização inteira.
    const geral = await rascunho(m);
    assert.equal((await publicar(m, m.semAlcance, geral, [entrada("CAR")])).status, 200);
    const deTodos = (await m.h.admin.checklistApplicabilityRule.findFirstOrThrow({ where: { tenant_id: m.org, template_id: geral.id } })).id;

    const lista = async (quem: Pessoa) => (await chamar(m, quem, `${REGRAS}?vehicleInspectionType=CAR`)).body.data.map((r: { yardId: string | null }) => r.yardId);
    assert.deepEqual(new Set(await lista(m.doPatio)), new Set([m.p1, null]));
    assert.deepEqual(new Set(await lista(m.semAlcance)), new Set([m.p1, m.p2, null]));

    const inexistente = await chamar(m, m.doPatio, `${REGRAS}/${randomUUID()}`, "PATCH", { isActive: false });
    assert.equal(inexistente.status, 404);
    assert.deepEqual(await chamar(m, m.doPatio, `${REGRAS}/${doOutro.body.data.id}`, "PATCH", { isActive: false }), inexistente);
    await recusa(m, () => chamar(m, m.doPatio, `${REGRAS}/${deTodos}`, "PATCH", { isActive: false }), 403, "applicability_organization_scope_required");
    const doPatio = (await m.h.admin.checklistApplicabilityRule.findFirstOrThrow({ where: { tenant_id: m.org, yard_id: m.p1 } })).id;
    await recusa(m, () => chamar(m, m.doPatio, `${REGRAS}/${doPatio}`, "PATCH", { yardId: null }), 403, "applicability_organization_scope_required");
    await recusa(m, () => chamar(m, m.doPatio, `${REGRAS}/${doPatio}`, "PATCH", { yardId: m.p2 }), 404, "yard_not_found");

    // Na custódia, a regra do pátio vence a de todos; o pátio sem regra própria usa a de todos.
    const { PrismaImpoundChecklistLinkRepository } = await import("../src/modules/impound/impound.checklist-link-prisma.repository.js");
    const vinculo = new PrismaImpoundChecklistLinkRepository(m.h.admin as never);
    assert.equal(await vinculo.findYardChecklistTemplate(m.org, "CAR", "custody_yard", m.p1), modelo.id);
    assert.equal(await vinculo.findYardChecklistTemplate(m.org, "CAR", "custody_yard", randomUUID()), geral.id);
  });
}
