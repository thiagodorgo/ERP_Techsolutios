import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, montarOsPatio, novaOs, novaPessoa, type MundoOsPatio, type Pessoa } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// F21 (T-84, CA-F21-4) — a vistoria nasce com modelo publicado, autor e alvo que existe e está no alcance; a marcação,
// em vistoria em andamento e em componente do modelo dela.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("F21 (preenchimento) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Corpo = Record<string, unknown>;
  type Mundo = MundoOsPatio & { doPatio: Pessoa; daEmpresa: Pessoa; modelo: string; campo: string; rascunho: string; campoAlheio: string };
  let mundoPromise: Promise<Mundo> | undefined;
  const mundo = () => (mundoPromise ??= montar());
  let aberto: MundoOsPatio | undefined;
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (aberto) await desmontarSessaoReal(aberto.h);
  });

  async function montar(): Promise<Mundo> {
    const m = (aberto = await montarOsPatio(connectionString!, "f21-vistoria"));
    const modelo = async (status: string) => {
      const t = await m.h.admin.checklistTemplate.create({ data: { tenant_id: m.org, name: `Modelo ${status}`, type: "custom", status, schema: {} } });
      const c = await m.h.admin.checklistTemplateComponent.create({
        data: { tenant_id: m.org, template_id: t.id, component_key: "mapa", type: "damage_map", label: "Avarias", order_index: 0, config: {}, validation_rules: {}, visibility_rules: {} },
      });
      return [t.id, c.id] as const;
    };
    const [publicado, campo] = await modelo("published");
    const [rascunho, campoAlheio] = await modelo("draft");
    return {
      ...m,
      doPatio: await novaPessoa(m, ["tenant_admin"], { patios: [m.p1] }),
      daEmpresa: await novaPessoa(m, ["tenant_admin"], "empresa"),
      modelo: publicado, campo, rascunho, campoAlheio,
    };
  }

  const RUNS = "/mobile/checklist-runs";
  const abrir = (m: Mundo, quem: Pessoa, corpo: Corpo) => chamar(m, quem, RUNS, "POST", { checklistId: m.modelo, ...corpo });
  const naOs = (id: string): Corpo => ({ relatedEntityType: "work_order", relatedEntityId: id });
  const total = async (m: Mundo) => [
    await m.h.admin.checklistRun.count({ where: { tenant_id: m.org } }),
    await m.h.admin.checklistMarker.count({ where: { tenant_id: m.org } }),
  ];

  test("T-84a a vistoria nasce com modelo publicado, autor e OS que existe no alcance de quem abre", async () => {
    const m = await mundo();
    const p1 = await novaOs(m, "Do pátio um", { authority_unit_id: m.unidade1, status: "open" });
    const p2 = await novaOs(m, "Do pátio dois", { authority_unit_id: m.unidade2, status: "open" });
    const deFora = await novaOs(m, "De outra organização", { status: "open" }, m.outraOrg);

    const antes = await total(m);
    const semPublicar = await abrir(m, m.daEmpresa, { checklistId: m.rascunho, ...naOs(p1) });
    assert.equal(semPublicar.status, 409, JSON.stringify(semPublicar.body));
    assert.equal(semPublicar.body.error.reason, "checklist_not_published");

    // Também para quem vê a organização inteira, e com a mesma resposta para o inexistente e para o alheio.
    const inexistente = await abrir(m, m.daEmpresa, naOs(randomUUID()));
    assert.equal(inexistente.status, 404, JSON.stringify(inexistente.body));
    assert.deepEqual(await abrir(m, m.daEmpresa, naOs(deFora)), inexistente);
    assert.deepEqual(await abrir(m, m.doPatio, naOs(p2)), inexistente);
    assert.equal((await abrir(m, m.daEmpresa, naOs("os-local-1"))).status, 400);

    for (const alvo of [{ relatedEntityType: "work_order" }, { relatedEntityId: p1 }, { relatedEntityType: "impound_process", relatedEntityId: randomUUID() }, { relatedEntityType: "outro", relatedEntityId: p1 }]) {
      const r = await abrir(m, m.daEmpresa, alvo);
      assert.equal(r.status, 422, JSON.stringify([alvo, r.body]));
      assert.equal(r.body.error.reason, "checklist_run_target_invalid");
    }
    const fila = await chamar(m, m.daEmpresa, "/mobile/sync/checklist-actions", "POST", {
      actions: [{ client_action_id: randomUUID(), type: "checklist.run_create", local_created_at: new Date().toISOString(), payload: { local_run_id: randomUUID(), checklist_id: m.modelo, related_entity_type: "work_order", related_entity_id: randomUUID() } }],
    });
    assert.equal(fila.body.data.rejected.length, 1, JSON.stringify(fila.body));
    assert.deepEqual(await total(m), antes, "a recusa não grava nada");

    for (const [quem, os] of [[m.doPatio, p1], [m.daEmpresa, p2]] as const) {
      const r = await abrir(m, quem, naOs(os));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const linha = await m.h.admin.checklistRun.findUniqueOrThrow({ where: { id: r.body.data.id } });
      assert.deepEqual([linha.started_by, linha.related_entity_type, linha.related_entity_id, linha.template_id], [quem.userId, "work_order", os, m.modelo]);
    }
    assert.equal((await abrir(m, m.doPatio, {})).status, 201, "a vistoria avulsa segue sem alvo");
  });

  test("T-84b a marcação nasce em vistoria em andamento e em componente do modelo dela", async () => {
    const m = await mundo();
    const run = (await abrir(m, m.daEmpresa, {})).body.data.id as string;
    const marcar = (id: string, componentId: string) => chamar(m, m.daEmpresa, `${RUNS}/${id}/markers`, "POST", { componentId, x: 1, y: 1, markerType: "damage" });
    const antes = await total(m);
    assert.equal((await marcar(randomUUID(), m.campo)).status, 404);
    assert.equal((await marcar(run, m.campoAlheio)).status, 404);
    assert.deepEqual(await total(m), antes);
    const criada = await marcar(run, m.campo);
    assert.equal(criada.status, 201, JSON.stringify(criada.body));

    const fim = await chamar(m, m.daEmpresa, `${RUNS}/${run}/complete`, "POST", {});
    assert.equal(fim.status, 200, JSON.stringify(fim.body));
    const depois = await total(m);
    assert.equal((await marcar(run, m.campo)).status, 409);
    assert.deepEqual(await total(m), depois);
  });
}
