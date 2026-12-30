import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { chamar, montarOsPatio, novaOs, novaPessoa, type MundoOsPatio, type Pessoa, type Resposta } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

// B-SEG-OS-PATIO (F2) — o painel, a série por dia, o desempenho dos técnicos e as aprovações contam e mostram só as OS que
// a lista mostra à MESMA pessoa. A lista é a régua: cada número é conferido contra ela, e ela contra a semente.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-OS-PATIO (números) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Linha = { id: string; status: string; tecnico: string | null };
  type Mundo = MundoOsPatio & {
    todas: string[];
    doP1: string[];
    doP2: string[];
    doTecnico: string[];
    aprovacao: { p1: string; p2: string; semPatio: string; semOs: string; fora: string };
    pessoas: Record<"p1" | "dois" | "empresa" | "administrador" | "nenhum" | "tecnico" | "visao", Pessoa>;
  };

  let mundoPromise: Promise<Mundo> | undefined;
  const mundo = () => (mundoPromise ??= montar());
  // Guardado antes da semente: se ela falhar no meio, o servidor ainda fecha e o arquivo termina.
  let aberto: MundoOsPatio | undefined;
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (aberto) await desmontarSessaoReal(aberto.h);
  });

  async function pedirAprovacao(m: MundoOsPatio, quem: string, work_order_id: string | null, tenant_id = m.org): Promise<string> {
    const linha = await m.h.admin.operationalApproval.create({
      data: { tenant_id, entity_type: work_order_id ? "work_order" : "evidence", entity_id: work_order_id ?? randomUUID(), work_order_id, requested_by_user_id: quem, pending_reason: "Conferência" },
    });
    return linha.id;
  }

  async function montar(): Promise<Mundo> {
    const m = (aberto = await montarOsPatio(connectionString!, "os-numeros"));
    const pessoas = {
      p1: await novaPessoa(m, ["manager"], { patios: [m.p1] }),
      dois: await novaPessoa(m, ["manager"], { patios: [m.p1, m.p2] }),
      empresa: await novaPessoa(m, ["manager"], "empresa"),
      administrador: await novaPessoa(m, ["tenant_admin"], "nenhum"),
      nenhum: await novaPessoa(m, ["manager"], "nenhum"),
      tecnico: await novaPessoa(m, ["field_technician"], { patios: [m.p1] }),
      visao: await novaPessoa(m, ["field_technician", "organization_view"], { patios: [m.p1] }),
    };
    const tecnico = pessoas.tecnico.userId;
    const ontem = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const u1 = { authority_unit_id: m.unidade1 };
    const u2 = { authority_unit_id: m.unidade2 };
    const doP1 = [
      await novaOs(m, "P1 crítica", { ...u1, status: "assigned", priority: "urgent", assigned_user_id: tecnico, assigned_operator_id: tecnico }),
      await novaOs(m, "P1 concluída", { ...u1, status: "completed", completed_at: new Date(), assigned_user_id: tecnico }),
      await novaOs(m, "P1 aberta", { ...u1, status: "open" }),
    ];
    const doP2 = [
      await novaOs(m, "P2 crítica", { ...u2, status: "open", priority: "urgent" }),
      await novaOs(m, "P2 atrasada", { ...u2, status: "assigned", scheduled_for: ontem, assigned_user_id: tecnico }),
      await novaOs(m, "P2 cancelada", { ...u2, status: "cancelled", cancelled_at: new Date(), financial_cancellation_decision: "keep", assigned_user_id: pessoas.visao.userId }),
      await novaOs(m, "P2 do técnico", { ...u2, status: "assigned", assigned_user_id: tecnico, assigned_operator_id: tecnico }),
    ];
    const semPatio = await novaOs(m, "Sem pátio", { status: "open", priority: "high", assigned_user_id: tecnico });
    const fora = await novaOs(m, "Outra organização", { authority_unit_id: m.unidadeFora, status: "open", priority: "urgent" }, m.outraOrg);
    // Os eventos mais novos são do Pátio 2: sem o recorte, tomariam as 10 vagas do painel.
    const evento = (work_order_id: string, minutos: number, tenant_id = m.org) =>
      m.h.admin.workOrderEvent.create({
        data: { tenant_id, work_order_id, event_type: "work_order_created", message: "OS criada", metadata: {}, created_at: new Date(Date.now() - minutos * 60_000) },
      });
    for (let i = 0; i < 12; i += 1) await evento(doP2[i % 3]!, i + 1);
    await evento(doP1[0]!, 60);
    await evento(semPatio, 61);
    await evento(fora, 1, m.outraOrg);
    const pede = pessoas.administrador.userId;
    const alguemDeFora = (await m.h.admin.user.findFirstOrThrow({ where: { tenant_id: m.outraOrg } })).id;
    const aprovacao = {
      p1: await pedirAprovacao(m, pede, doP1[1]!),
      p2: await pedirAprovacao(m, pede, doP2[0]!),
      semPatio: await pedirAprovacao(m, pessoas.dois.userId, semPatio),
      semOs: await pedirAprovacao(m, pede, null),
      fora: await pedirAprovacao(m, alguemDeFora, fora, m.outraOrg),
    };
    return { ...m, pessoas, doP1, doP2, doTecnico: [doP1[0]!, doP2[3]!], todas: [...doP1, ...doP2, semPatio], aprovacao };
  }

  const ok = async (m: Mundo, quem: Pessoa, caminho: string): Promise<any> => {
    const r = await chamar(m, quem, caminho);
    assert.equal(r.status, 200, `${caminho}: ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body.data ?? r.body;
  };
  async function lista(m: Mundo, quem: Pessoa): Promise<{ total: number; linhas: Linha[] }> {
    const r = await chamar(m, quem, "/work-orders?limit=100");
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const itens: Array<{ id: string }> = Array.isArray(r.body.data) ? r.body.data : (r.body.data?.items ?? r.body.items);
    const total: number = r.body.pagination?.total ?? r.body.meta?.total ?? r.body.data?.total ?? r.body.total;
    const gravadas = await m.h.admin.workOrder.findMany({ where: { id: { in: itens.map((item) => item.id) } } });
    return { total, linhas: gravadas.map((os) => ({ id: os.id, status: os.status, tecnico: os.assigned_user_id })) };
  }
  // Quem a pessoa é e o que a lista tem de mostrar a ela: a régua dos números.
  const esperado = (m: Mundo): ReadonlyArray<readonly [string, Pessoa, readonly string[]]> => [
    ["Pátio 1", m.pessoas.p1, m.doP1],
    ["Pátios 1 e 2", m.pessoas.dois, [...m.doP1, ...m.doP2]],
    ["empresa inteira", m.pessoas.empresa, m.todas],
    ["administrador sem acesso gravado", m.pessoas.administrador, m.todas],
    ["sem acesso gravado", m.pessoas.nenhum, []],
    ["técnico", m.pessoas.tecnico, m.doTecnico],
    ["técnico com a visão da organização", m.pessoas.visao, m.doP1],
  ];
  async function paraCada(m: Mundo, conferir: (nome: string, quem: Pessoa, daLista: { total: number; linhas: Linha[] }) => Promise<void>) {
    for (const [nome, quem, ids] of esperado(m)) {
      const daLista = await lista(m, quem);
      assert.deepEqual([daLista.total, daLista.linhas.map((os) => os.id).sort()], [ids.length, [...ids].sort()], `lista: ${nome}`);
      await conferir(nome, quem, daLista);
    }
  }
  const contar = (linhas: readonly Linha[], status: string) => linhas.filter((os) => os.status === status).length;

  test("N-01 painel conta e mostra só as OS da lista da pessoa", async () => {
    const m = await mundo();
    const criticas = new Set([m.doP1[0]!, m.doP2[0]!, m.doP2[1]!, m.todas.at(-1)!]);
    const cadastros = new Set<string>();
    await paraCada(m, async (nome, quem, { total, linhas }) => {
      const painel = await ok(m, quem, "/dashboard/summary");
      const ids = new Set(linhas.map((os) => os.id));
      assert.equal(painel.workOrders.total, total, nome);
      assert.deepEqual([painel.workOrders.createdToday <= total, painel.workOrders.createdThisWeek], [true, total], nome);
      for (const [status, quantos] of Object.entries(painel.workOrders.byStatus)) assert.equal(quantos, contar(linhas, status), `${nome}: ${status}`);
      assert.equal(painel.workOrders.overdue, ids.has(m.doP2[1]!) ? 1 : 0, nome);
      assert.deepEqual(painel.criticalWorkOrders.map((os: { id: string }) => os.id).sort(), [...criticas].filter((id) => ids.has(id)).sort(), nome);
      const comEvento = painel.recentEvents.map((evento: { workOrderId: string }) => evento.workOrderId);
      assert.deepEqual(comEvento.filter((id: string) => !ids.has(id)), [], `${nome}: evento de OS fora da lista`);
      cadastros.add(JSON.stringify(painel.registry));
    });
    const doP1 = await ok(m, m.pessoas.p1, "/dashboard/summary");
    assert.deepEqual(doP1.recentEvents.map((evento: { workOrderId: string }) => evento.workOrderId), [m.doP1[0]], "o evento antigo do Pátio 1 aparece");
    assert.equal(cadastros.size, 1, "as contagens de cadastro não mudam com o pátio");
  });

  test("N-02 a série por dia soma o mesmo que a lista", async () => {
    const m = await mundo();
    await paraCada(m, async (nome, quem, { total, linhas }) => {
      const { points } = await ok(m, quem, "/operations/work-orders-timeseries?days=7");
      const soma = (campo: "created" | "completed" | "cancelled") => points.reduce((acc: number, ponto: Record<string, number>) => acc + ponto[campo]!, 0);
      assert.deepEqual([soma("created"), soma("completed"), soma("cancelled")], [total, contar(linhas, "completed"), contar(linhas, "cancelled")], nome);
    });
  });

  test("N-03 o desempenho dos técnicos conta só as OS da lista", async () => {
    const m = await mundo();
    await paraCada(m, async (nome, quem, { linhas }) => {
      if (quem === m.pessoas.tecnico || quem === m.pessoas.visao) {
        assert.equal((await chamar(m, quem, "/operations/technician-performance")).status, 403, nome);
        return;
      }
      const { items } = await ok(m, quem, "/operations/technician-performance");
      const tecnicos = [...new Set(linhas.flatMap((os) => os.tecnico ?? []))].sort();
      assert.deepEqual(items.map((item: { operatorUserId: string }) => item.operatorUserId).sort(), tecnicos, nome);
      for (const item of items) {
        const dele = linhas.filter((os) => os.tecnico === item.operatorUserId);
        assert.deepEqual([item.assignedCount, item.completedCount, item.cancelledCount], [dele.length, contar(dele, "completed"), contar(dele, "cancelled")], nome);
      }
    });
    // Perguntar por um técnico que só atendeu o outro pátio não revela nada: a mesma linha zerada de quem não existe.
    const pergunta = (id: string) => ok(m, m.pessoas.p1, `/operations/technician-performance?operatorUserId=${id}`);
    const inexistente = randomUUID();
    assert.deepEqual(await pergunta(m.pessoas.visao.userId), JSON.parse(JSON.stringify(await pergunta(inexistente)).replaceAll(inexistente, m.pessoas.visao.userId)));
  });

  test("N-04 aprovação de OS de outro pátio não aparece, não abre e não se decide", async () => {
    const m = await mundo();
    const { p1, dois, empresa, administrador, nenhum, visao } = m.pessoas;
    const pendentes = async (quem: Pessoa, consulta = "") => (await ok(m, quem, `/approvals/pending${consulta}`)).map((item: { id: string }) => item.id).sort();
    const { aprovacao } = m;
    assert.deepEqual(await pendentes(p1), [aprovacao.p1, aprovacao.semOs].sort(), "a sem OS não é desta regra");
    assert.deepEqual(await pendentes(visao), [aprovacao.p1, aprovacao.semOs].sort());
    assert.deepEqual(await pendentes(nenhum), [aprovacao.semOs]);
    assert.deepEqual(await pendentes(dois), [aprovacao.p1, aprovacao.p2, aprovacao.semOs].sort());
    for (const quem of [empresa, administrador]) assert.deepEqual(await pendentes(quem), [aprovacao.p1, aprovacao.p2, aprovacao.semPatio, aprovacao.semOs].sort());
    assert.deepEqual(await pendentes(p1, `?workOrderId=${m.doP2[0]}`), []);

    const fotografia = async () => {
      const linhas = await m.h.admin.operationalApproval.findMany({ where: { tenant_id: { in: [m.org, m.outraOrg] } }, orderBy: { id: "asc" } });
      return JSON.stringify([linhas, await m.h.admin.auditLog.count({ where: { tenant_id: m.org, action: { startsWith: "approval." } } }), await m.h.admin.notification.count({ where: { tenant_id: m.org } })]);
    };
    const antes = await fotografia();
    const pedidos: ReadonlyArray<readonly [string, string, Record<string, unknown>?]> = [["", "GET"], ["/approve", "POST", { note: "ok" }], ["/reject", "POST", { reason: "não" }]];
    for (const [sufixo, metodo, corpo] of pedidos) {
      const inexistente: Resposta = await chamar(m, p1, `/approvals/${randomUUID()}${sufixo}`, metodo, corpo);
      assert.equal(inexistente.status, 404);
      for (const id of [aprovacao.p2, aprovacao.semPatio, aprovacao.fora]) assert.deepEqual(await chamar(m, p1, `/approvals/${id}${sufixo}`, metodo, corpo), inexistente, `${metodo} ${sufixo}`);
    }
    assert.equal(await fotografia(), antes, "a recusa não grava nada");

    assert.equal((await chamar(m, p1, `/approvals/${aprovacao.p1}`)).status, 200);
    const pendencia = await ok(m, p1, `/approvals/${aprovacao.p1}`);
    const os = await m.h.admin.workOrder.findFirstOrThrow({ where: { tenant_id: m.org, id: m.doP1[1] } });
    const solicitante = await m.h.admin.user.findFirstOrThrow({ where: { tenant_id: m.org, id: administrador.userId } });
    assert.equal(pendencia.record_number, os.code);
    assert.equal(pendencia.requested_by_name, solicitante.name);
    assert.equal(pendencia.decided_by_name, null);
    const semAlcanceDePessoa = await ok(m, nenhum, `/approvals/${aprovacao.semOs}`);
    assert.equal(semAlcanceDePessoa.requested_by_name, null);
    assert.equal(semAlcanceDePessoa.record_number, null);
    assert.equal((await chamar(m, empresa, `/approvals/${aprovacao.p2}`)).status, 200);
    assert.equal((await chamar(m, p1, `/approvals/${aprovacao.p1}/approve`, "POST", { note: "ok" })).status, 200, "a do pátio dele segue sendo decidida");
    const decidida = await ok(m, p1, `/approvals/${aprovacao.p1}`);
    const decisor = await m.h.admin.user.findFirstOrThrow({ where: { tenant_id: m.org, id: p1.userId } });
    assert.equal(decidida.record_number, os.code);
    assert.equal(decidida.decided_by_name, decisor.name);
    // OS antiga, sem pátio e sem unidade: não fica presa. Decide quem vê a empresa inteira ou o administrador sem acesso gravado.
    assert.equal((await chamar(m, administrador, `/approvals/${aprovacao.semPatio}/approve`, "POST", { note: "ok" })).status, 200);
    assert.equal((await chamar(m, empresa, `/approvals/${aprovacao.p2}/reject`, "POST", { reason: "não" })).status, 200);
  });

  test("T-CENTRAL-ATOMICIDADE-DB · rota reverte aprovação, aviso e auditoria quando a emissão falha", async () => {
    const m = await mundo();
    const { administrador, p1 } = m.pessoas;
    const os = await novaOs(m, "Ordem para conferir aviso", { yard_id: m.p1, status: "completed" });
    const id = await pedirAprovacao(m, administrador.userId, os);
    const path = `/approvals/${id}/approve`;
    const avisos = { tenant_id: m.org, recipient_user_id: administrador.userId, idempotency_key: `${id}:approved` };
    const trilha = { tenant_id: m.org, action: "approval.approved", entity_id: os };
    const { PrismaNotificationRepository } = await import("../src/modules/notifications/notification-prisma.repository.js");
    const create = PrismaNotificationRepository.prototype.create;
    let falhasInjetadas = 0;
    PrismaNotificationRepository.prototype.create = async function (input) {
      const aviso = await create.call(this, input);
      if (input.tenantId === m.org && input.idempotencyKey === avisos.idempotency_key) {
        // Queda da infraestrutura depois do INSERT: é a falha que a rota devolve como 500 (um `Error` qualquer vira 400).
        falhasInjetadas += 1;
        throw new Error("Connection terminated unexpectedly");
      }
      return aviso;
    };
    try {
      assert.equal((await chamar(m, p1, path, "POST", { note: "Conferido" })).status, 500);
    } finally {
      PrismaNotificationRepository.prototype.create = create;
    }
    assert.equal(falhasInjetadas, 1, "a falha tem de acontecer depois de o aviso ser gravado, dentro da decisão");
    const registro = await m.h.admin.operationalApproval.findFirstOrThrow({ where: { id, tenant_id: m.org } });
    assert.equal(registro.status, "pending_approval");
    assert.equal(registro.decided_at, null);
    assert.equal(await m.h.admin.notification.count({ where: avisos }), 0);
    assert.equal(await m.h.admin.auditLog.count({ where: trilha }), 0);
    assert.equal((await chamar(m, p1, path, "POST", { note: "Conferido" })).status, 200);
    assert.equal(await m.h.admin.notification.count({ where: avisos }), 1);
    assert.equal(await m.h.admin.auditLog.count({ where: trilha }), 1);
  });
}
