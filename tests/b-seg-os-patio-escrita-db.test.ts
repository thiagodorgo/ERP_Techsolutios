import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, gravarAlcance, montarOsPatio, novaOs, novaPessoa, type MundoOsPatio, type Pessoa } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// B-SEG-OS-PATIO (F3) — ninguém mexe na OS nem no despacho que não vê: a resposta é a da OS inexistente, em status e corpo,
// e o banco fica igual. Cada recusa tem o par que grava: a mesma escrita na OS do pátio da pessoa.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-OS-PATIO (escrita) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Corpo = Record<string, unknown>;
  type Mundo = MundoOsPatio & {
    gestor: Pessoa;
    daEmpresa: Pessoa;
    tecnico: Pessoa;
    outroTecnico: Pessoa;
    os: { p2: string; semPatio: string; fora: string };
    despacho: { p2: string; semPatio: string };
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
    const m = (aberto = await montarOsPatio(connectionString!, "os-escrita"));
    const gestor = await novaPessoa(m, ["manager"], { patios: [m.p1] });
    const daEmpresa = await novaPessoa(m, ["manager"], "empresa");
    const tecnico = await novaPessoa(m, ["field_technician"], { patios: [m.p1] });
    const outroTecnico = await novaPessoa(m, ["field_technician"], "nenhum");
    const os = {
      p2: await novaOs(m, "Do pátio dois", { authority_unit_id: m.unidade2, status: "open" }),
      semPatio: await novaOs(m, "Sem pátio", { status: "open" }),
      fora: await novaOs(m, "De outra organização", { authority_unit_id: m.unidadeFora, status: "open" }, m.outraOrg),
    };
    const despacho = { p2: await novoDespacho(m, os.p2, outroTecnico), semPatio: await novoDespacho(m, os.semPatio, outroTecnico) };
    return { ...m, gestor, daEmpresa, tecnico, outroTecnico, os, despacho };
  }

  async function novoDespacho(m: MundoOsPatio, work_order_id: string, alvo: Pessoa): Promise<string> {
    return (await m.h.admin.fieldDispatch.create({ data: { tenant_id: m.org, work_order_id, operator_user_id: alvo.userId, status: "assigned", metadata: {} } })).id;
  }
  const doPatio1 = (m: Mundo, titulo: string, extra: Corpo = {}) => novaOs(m, titulo, { authority_unit_id: m.unidade1, status: "open", ...extra });

  // Tudo o que uma escrita de OS ou de despacho poderia deixar, nas duas organizações.
  async function fotografia(m: Mundo): Promise<string> {
    const tabelas = [
      "work_orders", "work_order_events", "work_order_assignments", "work_order_comments", "work_order_attachments", "work_order_checklists",
      "field_dispatches", "field_dispatch_events", "mobile_evidences", "notifications",
    ];
    const linhas: unknown[] = [];
    for (const tabela of tabelas) {
      linhas.push([tabela, await m.h.admin.$queryRawUnsafe(`SELECT to_jsonb(t) AS linha FROM "${tabela}" t WHERE tenant_id = ANY($1::uuid[]) ORDER BY id`, [m.org, m.outraOrg])]);
    }
    return JSON.stringify(linhas);
  }

  test("E-01 escrita na OS fora do pátio responde como a inexistente e não grava; na do pátio, grava", async () => {
    const m = await mundo();
    const outro = randomUUID();
    const escritas: ReadonlyArray<readonly [string, string, Corpo?]> = [
      ["PATCH", "", { title: "Título alheio" }],
      ["PATCH", "/status", { status: "assigned" }],
      ["PATCH", "/mileage", { mileage_start: 10 }],
      ["PATCH", "/checklists", { add: [{ checklist_id: outro, role: "collection" }] }],
      ["POST", "/assign", { operatorId: m.tecnico.userId, userId: m.tecnico.userId }],
      ["POST", "/cancel", { reason: "Motivo", financial_decision: "keep" }],
      ["POST", "/duplicate", {}],
      ["POST", "/geocode", {}],
      ["POST", "/geocode-destination", {}],
      ["POST", "/attachments", {}],
      ["DELETE", `/attachments/${outro}`],
      ["POST", "/comments", { message: "Comentário" }],
      ["PATCH", `/comments/${outro}`, { message: "Comentário" }],
      ["DELETE", `/comments/${outro}`],
      ["POST", `/comments/${outro}/tags/${outro}`],
      ["DELETE", `/comments/${outro}/tags/${outro}`],
    ];
    const antes = await fotografia(m);
    const erros: string[] = [];
    for (const [metodo, sufixo, corpo] of escritas) {
      const inexistente = await chamar(m, m.gestor, `/work-orders/${randomUUID()}${sufixo}`, metodo, corpo);
      if (inexistente.status !== 404) erros.push(`inexistente ${metodo} ${sufixo}: ${inexistente.status} ${JSON.stringify(inexistente.body)}`);
      for (const [nome, id] of Object.entries(m.os)) {
        const r = await chamar(m, m.gestor, `/work-orders/${id}${sufixo}`, metodo, corpo);
        if (JSON.stringify(r) !== JSON.stringify(inexistente)) erros.push(`${nome} ${metodo} ${sufixo}: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      }
    }
    assert.deepEqual(erros, []);
    assert.equal(await fotografia(m), antes, "a recusa não grava nada");

    // As mesmas escritas valem no pátio da pessoa, e em qualquer pátio para quem vê a empresa inteira.
    for (const [nome, quem, unidade] of [["gestor do Pátio 1", m.gestor, m.unidade1], ["empresa inteira no Pátio 2", m.daEmpresa, m.unidade2]] as const) {
      const nova = () => novaOs(m, "Para escrever", { authority_unit_id: unidade, status: "open" });
      const [editada, atribuida, cancelada] = [await nova(), await nova(), await nova()];
      const respostas = {
        editar: await chamar(m, quem, `/work-orders/${editada}`, "PATCH", { title: "Título novo" }),
        comentar: await chamar(m, quem, `/work-orders/${editada}/comments`, "POST", { message: "Comentário" }),
        quilometragem: await chamar(m, quem, `/work-orders/${editada}/mileage`, "PATCH", { mileage_start: 10 }),
        duplicar: await chamar(m, quem, `/work-orders/${editada}/duplicate`, "POST", {}),
        atribuir: await chamar(m, quem, `/work-orders/${atribuida}/assign`, "POST", { operatorId: m.tecnico.userId, userId: m.tecnico.userId }),
        situacao: await chamar(m, quem, `/work-orders/${atribuida}/status`, "PATCH", { status: "accepted" }),
        cancelar: await chamar(m, quem, `/work-orders/${cancelada}/cancel`, "POST", { reason: "Motivo", financial_decision: "keep" }),
      };
      for (const [acao, r] of Object.entries(respostas)) assert.ok(r.status === 200 || r.status === 201, `${nome}, ${acao}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      const gravada = await m.h.admin.workOrder.findUniqueOrThrow({ where: { id: editada } });
      assert.equal(gravada.title, "Título novo", nome);
    }
  });

  test("E-02 despacho de OS fora do pátio não se cria, não muda e não se reatribui", async () => {
    const m = await mundo();
    const rota = "/operations/dispatches";
    const criar = (workOrderId: string, extra: Corpo = {}): Corpo => ({ workOrderId, operatorUserId: m.tecnico.userId, status: "draft", ...extra });
    // A chave de repetição de um despacho que ela não vê não o devolve.
    const chave = `chave-${randomUUID()}`;
    assert.equal((await chamar(m, m.daEmpresa, rota, "POST", criar(m.os.p2, { idempotencyKey: chave }))).status, 201);
    const antes = await fotografia(m);
    const inexistente = await chamar(m, m.gestor, rota, "POST", criar(randomUUID()));
    assert.equal(inexistente.status, 404);
    for (const id of Object.values(m.os)) assert.deepEqual(await chamar(m, m.gestor, rota, "POST", criar(id)), inexistente);
    assert.deepEqual(await chamar(m, m.gestor, rota, "POST", criar(m.os.p2, { idempotencyKey: chave })), inexistente);
    for (const [sufixo, corpo] of [["/status", { status: "accepted" }], ["/status", { status: "cancelled", reason: "x" }], ["/reassign", { operatorUserId: m.tecnico.userId }]] as const) {
      const semDespacho = await chamar(m, m.gestor, `${rota}/${randomUUID()}${sufixo}`, "PATCH", corpo);
      assert.equal(semDespacho.status, 404, sufixo);
      for (const id of Object.values(m.despacho)) assert.deepEqual(await chamar(m, m.gestor, `${rota}/${id}${sufixo}`, "PATCH", corpo), semDespacho, sufixo);
    }
    assert.equal(await fotografia(m), antes, "a recusa não grava nada");

    const dele = await doPatio1(m, "Para despachar");
    const criado = await chamar(m, m.gestor, rota, "POST", criar(dele, { status: "assigned" }));
    assert.equal(criado.status, 201, JSON.stringify(criado.body).slice(0, 200));
    const id = criado.body.data.id;
    assert.equal((await chamar(m, m.gestor, `${rota}/${id}/status`, "PATCH", { status: "accepted" })).status, 200);
    const reatribuido = await chamar(m, m.gestor, `${rota}/${id}/reassign`, "PATCH", { operatorUserId: m.outroTecnico.userId });
    assert.equal(reatribuido.status, 200, JSON.stringify(reatribuido.body).slice(0, 200));
    assert.equal((await chamar(m, m.daEmpresa, `${rota}/${m.despacho.semPatio}/status`, "PATCH", { status: "accepted" })).status, 200);
  });

  test("E-03 a fila do app não mexe na OS fora do pátio", async () => {
    const m = await mundo();
    const agora = new Date().toISOString();
    const lote = async (rota: string, tipo: string, payload: Corpo) => {
      const id = randomUUID();
      const r = await chamar(m, m.gestor, `/mobile/sync/${rota}`, "POST", {
        actions: [{ client_action_id: id, client_evidence_id: id, type: tipo, local_created_at: agora, payload }],
      });
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
      const corpo = r.body.data ?? r.body;
      return { aceitas: corpo.accepted.length as number, recusada: JSON.stringify(corpo.rejected).replaceAll(id, "ID") };
    };
    const casos: ReadonlyArray<readonly [string, string, (id: string) => Corpo]> = [
      ["work-order-actions", "work_order.assign", (id) => ({ work_order_id: id, operator_id: m.tecnico.userId, user_id: m.tecnico.userId })],
      ["work-order-actions", "work_order.assign", (id) => ({ work_order_id: id, operator_id: m.tecnico.userId, expected_technician_id: randomUUID() })],
      ["work-order-actions", "work_order.status_change", (id) => ({ work_order_id: id, status: "assigned" })],
      ["work-order-actions", "work_order.mileage", (id) => ({ work_order_id: id, mileage_start: 10 })],
      ["evidence-actions", "evidence.work_order_observation", (id) => ({ work_order_id: id, note: "Observação" })],
      ["inventory-actions", "work_order_material.add", (id) => ({ work_order_id: id, sku: "SKU-SINTETICO", quantity: 1 })],
    ];
    const antes = await fotografia(m);
    for (const [rota, tipo, payload] of casos) {
      const falta = randomUUID();
      const inexistente = await lote(rota, tipo, payload(falta));
      assert.equal(inexistente.aceitas, 0, tipo);
      assert.match(inexistente.recusada, /not_found/, tipo);
      for (const id of Object.values(m.os)) {
        const r = await lote(rota, tipo, payload(id));
        assert.deepEqual({ ...r, recusada: r.recusada.replaceAll(id, "OS") }, { ...inexistente, recusada: inexistente.recusada.replaceAll(falta, "OS") }, tipo);
      }
    }
    assert.equal(await fotografia(m), antes, "a recusa não grava nada");
    const dele = await doPatio1(m, "Pelo app");
    assert.equal((await lote("evidence-actions", "evidence.work_order_observation", { work_order_id: dele, note: "Observação" })).aceitas, 1);
    assert.equal((await lote("work-order-actions", "work_order.status_change", { work_order_id: dele, status: "assigned" })).aceitas, 1);
  });

  test("E-04 perder o pátio vale na escrita seguinte; o técnico segue na regra dele", async () => {
    const m = await mundo();
    const pessoa = await novaPessoa(m, ["manager"], { patios: [m.p1] });
    const os = await doPatio1(m, "Do pátio um");
    const editar = (quem: Pessoa, id: string) => chamar(m, quem, `/work-orders/${id}`, "PATCH", { title: "Editada" });
    assert.equal((await editar(pessoa, os)).status, 200);
    await gravarAlcance(m, pessoa.userId, { patios: [m.p2] });
    assert.deepEqual(await editar(pessoa, os), await editar(pessoa, randomUUID()));
    assert.equal((await editar(pessoa, m.os.p2)).status, 200);

    const doTecnico = await novaOs(m, "Do técnico, em outro pátio", { authority_unit_id: m.unidade2, status: "assigned", assigned_user_id: m.tecnico.userId, assigned_operator_id: m.tecnico.userId });
    assert.equal((await chamar(m, m.tecnico, `/work-orders/${doTecnico}/status`, "PATCH", { status: "accepted" })).status, 200, "a dele, em qualquer pátio");
    const alheia = await chamar(m, m.tecnico, `/work-orders/${os}/status`, "PATCH", { status: "assigned" });
    assert.deepEqual([alheia.status, alheia.body.error?.reason], [403, "not_assigned_to_actor"], "a de outro técnico segue 403, como o app espera");
  });
}
