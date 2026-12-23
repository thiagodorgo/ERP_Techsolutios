import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, montarOsPatio, novaOs, novaPessoa, type MundoOsPatio, type Pessoa } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// B-SEG-OS-PATIO — a vistoria da OS segue o pátio da OS, na leitura e na escrita. A avulsa, sem OS, não é desta regra.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-OS-PATIO (vistoria) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Corpo = Record<string, unknown>;
  type Mundo = MundoOsPatio & {
    doPatio: Pessoa;
    daEmpresa: Pessoa;
    modelo: string;
    campo: string;
    os: { p1: string; p2: string; semPatio: string };
    vistoria: { p1: string; p2: string; semPatio: string; avulsa: string };
  };
  let mundoPromise: Promise<Mundo> | undefined;
  const mundo = () => (mundoPromise ??= montar());
  // Guardado antes da semente: se ela falhar no meio, o servidor ainda fecha e o arquivo termina.
  let aberto: MundoOsPatio | undefined;
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (aberto) await desmontarSessaoReal(aberto.h);
  });

  async function montar(): Promise<Mundo> {
    const m = (aberto = await montarOsPatio(connectionString!, "os-vistoria"));
    // O administrador com pátio gravado segue o gravado, e tem todas as chaves da vistoria.
    const doPatio = await novaPessoa(m, ["tenant_admin"], { patios: [m.p1] });
    const daEmpresa = await novaPessoa(m, ["tenant_admin"], "empresa");
    const modelo = await m.h.admin.checklistTemplate.create({
      data: { tenant_id: m.org, name: "Vistoria sintética", type: "custom", status: "published", schema: {}, published_at: new Date() },
    });
    const campo = await m.h.admin.checklistTemplateComponent.create({
      data: { tenant_id: m.org, template_id: modelo.id, component_key: "obs", type: "observation", label: "Observação", order_index: 0, config: {}, validation_rules: {}, visibility_rules: {} },
    });
    const os = {
      p1: await novaOs(m, "Do pátio um", { authority_unit_id: m.unidade1, status: "open" }),
      p2: await novaOs(m, "Do pátio dois", { authority_unit_id: m.unidade2, status: "open" }),
      semPatio: await novaOs(m, "Sem pátio", { status: "open" }),
    };
    const nova = async (id: string | null) =>
      (await m.h.admin.checklistRun.create({ data: { tenant_id: m.org, template_id: modelo.id, template_version: 1, related_entity_type: id ? "work_order" : null, related_entity_id: id } })).id;
    const vistoria = { p1: await nova(os.p1), p2: await nova(os.p2), semPatio: await nova(os.semPatio), avulsa: await nova(null) };
    return { ...m, doPatio, daEmpresa, modelo: modelo.id, campo: campo.id, os, vistoria };
  }

  async function fotografia(m: Mundo): Promise<string> {
    const linhas: unknown[] = [];
    for (const tabela of ["checklist_runs", "checklist_run_answers", "checklist_attachments", "checklist_markers", "checklist_acknowledgements"]) {
      linhas.push(await m.h.admin.$queryRawUnsafe(`SELECT to_jsonb(t) AS linha FROM "${tabela}" t WHERE tenant_id = $1::uuid ORDER BY id`, m.org));
    }
    return JSON.stringify(linhas);
  }
  const RUNS = "/mobile/checklist-runs";
  const resposta = (m: Mundo): Corpo => ({ answers: [{ componentId: m.campo, value: "ok" }] });

  test("V-01 a lista, a comparação e o anexo da vistoria seguem o pátio da OS", async () => {
    const m = await mundo();
    const lista = async (quem: Pessoa, os: string) => {
      const r = await chamar(m, quem, `${RUNS}?workOrderId=${os}`);
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
      return r.body.data.map((item: { id: string }) => item.id);
    };
    assert.deepEqual(await lista(m.doPatio, m.os.p1), [m.vistoria.p1]);
    for (const os of [m.os.p2, m.os.semPatio, randomUUID()]) assert.deepEqual(await lista(m.doPatio, os), []);
    assert.deepEqual(await lista(m.daEmpresa, m.os.p2), [m.vistoria.p2]);

    for (const sufixo of ["/comparison", `/attachments/${randomUUID()}/download`]) {
      const inexistente = await chamar(m, m.doPatio, `${RUNS}/${randomUUID()}${sufixo}`);
      assert.equal(inexistente.status, 404);
      for (const id of [m.vistoria.p2, m.vistoria.semPatio]) assert.deepEqual(await chamar(m, m.doPatio, `${RUNS}/${id}${sufixo}`), inexistente, sufixo);
    }
    for (const [quem, id] of [[m.doPatio, m.vistoria.p1], [m.doPatio, m.vistoria.avulsa], [m.daEmpresa, m.vistoria.p2]] as const) {
      assert.equal((await chamar(m, quem, `${RUNS}/${id}/comparison`)).status, 200);
    }
  });

  test("V-02 ninguém escreve na vistoria de OS que não vê, nem abre vistoria nela", async () => {
    const m = await mundo();
    const criar = (os: string): Corpo => ({ checklistId: m.modelo, relatedEntityType: "work_order", relatedEntityId: os });
    const escritas: ReadonlyArray<readonly [string, string, Corpo]> = [
      ["PATCH", "", resposta(m)],
      ["POST", "/markers", { componentId: m.campo, x: 1, y: 1, markerType: "damage" }],
      ["POST", "/complete", {}],
      ["POST", "/reopen", { reason: "Correção" }],
      ["POST", "/divergence", { componentId: m.campo, observation: "Risco" }],
      ["POST", "/acknowledgement", { message: "Ciente" }],
    ];
    const antes = await fotografia(m);
    for (const [metodo, sufixo, corpo] of escritas) {
      const inexistente = await chamar(m, m.doPatio, `${RUNS}/${randomUUID()}${sufixo}`, metodo, corpo);
      assert.equal(inexistente.status, 404, `${metodo} ${sufixo}: ${JSON.stringify(inexistente.body)}`);
      for (const id of [m.vistoria.p2, m.vistoria.semPatio]) assert.deepEqual(await chamar(m, m.doPatio, `${RUNS}/${id}${sufixo}`, metodo, corpo), inexistente, `${metodo} ${sufixo}`);
    }
    const semOs = await chamar(m, m.doPatio, RUNS, "POST", criar(randomUUID()));
    assert.equal(semOs.status, 404, JSON.stringify(semOs.body));
    for (const os of [m.os.p2, m.os.semPatio]) assert.deepEqual(await chamar(m, m.doPatio, RUNS, "POST", criar(os)), semOs);
    assert.equal(await fotografia(m), antes, "a recusa não grava nada");

    for (const [quem, os, id] of [[m.doPatio, m.os.p1, m.vistoria.p1], [m.daEmpresa, m.os.p2, m.vistoria.p2]] as const) {
      const editada = await chamar(m, quem, `${RUNS}/${id}`, "PATCH", resposta(m));
      assert.equal(editada.status, 200, JSON.stringify(editada.body).slice(0, 200));
      const criada = await chamar(m, quem, RUNS, "POST", criar(os));
      assert.equal(criada.status, 201, JSON.stringify(criada.body).slice(0, 200));
    }
  });
}
