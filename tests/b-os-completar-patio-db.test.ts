import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa, type Alcance, type Pessoa } from "./helpers/work-order-yard.js";

// F3 — completar e trocar o pátio da OS. Sessão real, alcance gravado, papel sem superusuário e sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("F3 (pátio da OS) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  // Falha forçada DENTRO da transação do produto (mutação do item 3 da emenda): o cliente do app é embrulhado.
  const falhar = { auditoria: false, evento: false };
  let falhas = 0;
  let h: SessaoRealHarness;
  let admin: PrismaClient;
  let org = "";
  let outraOrg = "";
  let filial = "";
  let norte = "";
  let sul = "";
  let leste = "";
  let inativo = "";
  let deFora = "";
  let empresa: Pessoa;
  let empresa2: Pessoa;
  let doNorte: Pessoa;
  let doNorteESul: Pessoa;
  let campo: Pessoa;
  let auditor: Pessoa;

  const patio = async (tenant_id: string, branch_id: string, name: string, active = true) =>
    (await admin.yard.create({ data: { tenant_id, branch_id, name, address: "Rua Sintética", active } })).id;

  before(async () => {
    h = await montarSessaoReal(connectionString, {
      embrulharCliente: (client) =>
        client.$extends({
          query: {
            auditLog: {
              create({ args, query }) {
                if (falhar.auditoria && args.data.action === "work_order.yard_changed") {
                  falhas += 1;
                  throw new Error("falha sintética na auditoria");
                }
                return query(args);
              },
            },
            workOrderEvent: {
              create({ args, query }) {
                if (falhar.evento && args.data.event_type === "work_order_yard_changed") {
                  falhas += 1;
                  throw new Error("falha sintética no evento");
                }
                return query(args);
              },
            },
          },
        }) as unknown as PrismaClient,
    });
    admin = h.admin;
    org = (await novaOrganizacao(h, "os-completar-1")).tenantId;
    outraOrg = (await novaOrganizacao(h, "os-completar-2")).tenantId;
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    filial = await insertFilialSql(admin, org);
    norte = await patio(org, filial, "Norte");
    sul = await patio(org, filial, "Sul");
    leste = await patio(org, filial, "Leste");
    inativo = await patio(org, filial, "Desativado", false);
    deFora = await patio(outraOrg, await insertFilialSql(admin, outraOrg), "De fora");
    const pessoa = (papel: string, alcance: Alcance) => novaPessoa(h, org, papel, alcance);
    empresa = await pessoa("tenant_admin", "empresa");
    empresa2 = await pessoa("manager", "empresa");
    doNorte = await pessoa("operator", { patios: [norte] });
    doNorteESul = await pessoa("operator", { patios: [norte, sul] });
    campo = await pessoa("field_technician", "empresa");
    auditor = await pessoa("auditor", "empresa");
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  const chamar = (quem: Pessoa, method: string, caminho: string, body?: Record<string, unknown>) =>
    requestJson(h.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers, ...(body ? { body } : {}) });
  const trocar = (quem: Pessoa, id: string, yard_id: string, expected_yard_id: string | null, reason?: string) =>
    chamar(quem, "PATCH", `/work-orders/${id}/yard`, { yard_id, expected_yard_id, ...(reason === undefined ? {} : { reason }) });

  async function novaOs(over: { yard_id?: string; status?: string; financial_cancellation_decision?: string; authority_unit_id?: string; tenant_id?: string } = {}): Promise<string> {
    const { id } = await admin.workOrder.create({
      data: { tenant_id: org, code: `F3-${randomUUID().slice(0, 12)}`, title: "OS sintética", ...over } as never,
      select: { id: true },
    });
    return id;
  }
  const patioDaOs = async (id: string) => (await admin.workOrder.findUniqueOrThrow({ where: { id } })).yard_id;
  const eventos = (id: string) =>
    admin.workOrderEvent.findMany({ where: { work_order_id: id, event_type: "work_order_yard_changed" } });
  const auditorias = (id: string) => admin.auditLog.findMany({ where: { tenant_id: org, action: "work_order.yard_changed", entity_id: id } });
  const intacta = async (id: string, yardId: string | null, nome: string) => {
    assert.equal(await patioDaOs(id), yardId, `${nome}: pátio intacto`);
    assert.equal((await eventos(id)).length, 0, `${nome}: sem evento`);
    assert.equal((await auditorias(id)).length, 0, `${nome}: sem auditoria`);
  };
  const resposta = (r: { status: number; body: any }) => [r.status, r.body?.error?.reason];
  const itens = (r: { body: any }): any[] => r.body.items ?? r.body.data.items;

  /**
   * Barreira: segura a linha com a conexão do administrador e solta só com todos os pedidos esperando por ela. Cada pedido sai
   * depois de o anterior já estar na fila, para nenhum estourar a espera curta do produto enquanto o outro ainda chega.
   */
  async function comTrava<T>(sql: string, id: string, pedidos: ReadonlyArray<() => Promise<T>>, antesDeSoltar?: (tx: any) => Promise<void>) {
    const emVoo: Promise<T>[] = [];
    await admin.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(sql, id);
        if (antesDeSoltar) await antesDeSoltar(tx);
        for (const pedido of pedidos) {
          emVoo.push(pedido());
          for (let i = 0; ; i += 1) {
            const [{ total }] = await admin.$queryRawUnsafe<[{ total: number }]>(
              `SELECT count(*)::int AS total FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`,
              h.role.roleName,
            );
            if (total >= emVoo.length) break;
            assert.ok(i < 150, `barreira: ${emVoo.length} pedidos deveriam estar esperando (há ${total})`);
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }
      },
      { timeout: 10_000 },
    );
    return Promise.all(emVoo);
  }
  const TRAVA_OS = "SELECT id FROM work_orders WHERE id = $1::uuid FOR UPDATE";
  const TRAVA_PESSOA = "SELECT id FROM users WHERE id = $1::uuid FOR UPDATE";

  test("T-1 completar: a OS antiga sem pátio ganha pátio, com evento e auditoria, e as pessoas do pátio passam a vê-la", async () => {
    const id = await novaOs(); // OS antiga, gravada antes de o pátio ser obrigatório
    assert.equal((await chamar(doNorte, "GET", `/work-orders/${id}`)).status, 404, "antes: quem é do pátio não a vê");
    const r = await trocar(empresa, id, norte, null);
    assert.deepEqual([r.status, r.body.data.yardId], [200, norte], "sem motivo");
    assert.equal(await patioDaOs(id), norte);
    assert.equal((await chamar(doNorte, "GET", `/work-orders/${id}`)).status, 200, "depois: vê");
    const [evento, ...resto] = await eventos(id);
    assert.equal(resto.length, 0);
    assert.deepEqual(evento!.metadata, { fromYardId: null, toYardId: norte });
    assert.equal(evento!.actor_user_id, empresa.userId);
    assert.equal((await auditorias(id)).length, 1);
  });

  test("T-1b trocar: motivo no evento e nunca na auditoria", async () => {
    const id = await novaOs({ yard_id: norte });
    const motivo = `Motivo sintético ${randomUUID()}`;
    assert.equal((await trocar(doNorteESul, id, sul, norte, motivo)).status, 200);
    const [evento] = await eventos(id);
    assert.deepEqual(evento!.metadata, { fromYardId: norte, toYardId: sul, reason: motivo });
    const [auditoria] = await auditorias(id);
    const metadata = JSON.stringify(auditoria!.metadata);
    assert.ok(metadata.includes(norte) && metadata.includes(sul), "a auditoria leva os identificadores");
    assert.ok(!metadata.includes(motivo), "a auditoria não leva o texto do motivo");
    assert.equal(auditoria!.actor_user_id, doNorteESul.userId);
  });

  test("T-2 alcance: fora do atual 404, fora do novo 422, sem pátio só a empresa inteira, outra organização 404", async () => {
    const noSul = await novaOs({ yard_id: sul });
    const inexistente = await trocar(doNorte, randomUUID(), norte, null);
    const foraDoAtual = await trocar(doNorte, noSul, norte, sul, "motivo");
    assert.deepEqual([foraDoAtual.status, foraDoAtual.body], [404, inexistente.body], "404 igual ao de OS inexistente");
    await intacta(noSul, sul, "fora do atual");

    const noNorte = await novaOs({ yard_id: norte });
    for (const [nome, quem, novo] of [["fora do novo", doNorte, sul], ["inativo", empresa, inativo], ["de outra organização", empresa, deFora]] as const) {
      assert.deepEqual(resposta(await trocar(quem, noNorte, novo, norte, "motivo")), [422, "yard_not_available"], nome);
      await intacta(noNorte, norte, nome);
    }

    const semPatio = await novaOs();
    assert.equal((await trocar(doNorteESul, semPatio, norte, null)).status, 404, "sem pátio: só quem vê a empresa inteira");
    await intacta(semPatio, null, "sem pátio, alcance restrito");

    const alheia = await novaOs({ tenant_id: outraOrg, yard_id: deFora });
    assert.equal((await trocar(empresa, alheia, norte, deFora, "motivo")).status, 404, "outra organização");
    await intacta(alheia, deFora, "outra organização");
  });

  test("T-3 duas trocas simultâneas: uma vence, a outra 409 com o pátio atual; um evento só (10 vezes)", { timeout: 120_000 }, async () => {
    for (let volta = 0; volta < 10; volta += 1) {
      const id = await novaOs({ yard_id: norte });
      const [a, b] = await comTrava(TRAVA_OS, id, [() => trocar(empresa, id, sul, norte, "A"), () => trocar(empresa2, id, leste, norte, "B")]);
      const [ganhou, perdeu] = a!.status === 200 ? [a!, b!] : [b!, a!];
      assert.deepEqual([ganhou.status, ...resposta(perdeu)], [200, 409, "yard_changed"], `volta ${volta}: ${a!.status}/${b!.status}`);
      const atual = await admin.yard.findUniqueOrThrow({ where: { id: (await patioDaOs(id))! }, select: { id: true, name: true } });
      assert.deepEqual(perdeu.body.error.currentYard, atual, `volta ${volta}: nome do pátio atual`);
      assert.equal((await eventos(id)).length, 1, `volta ${volta}: um evento`);
      assert.equal((await auditorias(id)).length, 1);
    }
  });

  test("T-3b o 409 não entrega o pátio atual a quem não o alcança; expected_yard_id é obrigatório", async () => {
    const noSul = await novaOs({ yard_id: sul });
    const r = await trocar(doNorte, noSul, norte, norte, "motivo");
    assert.equal(r.status, 404);
    assert.ok(!JSON.stringify(r.body).includes(sul));
    const semEsperado = await chamar(empresa, "PATCH", `/work-orders/${noSul}/yard`, { yard_id: norte, reason: "x" });
    assert.deepEqual(resposta(semEsperado), [400, "expected_yard_id_required"]);
    const atrasado = await trocar(empresa, noSul, leste, null);
    assert.deepEqual([atrasado.status, atrasado.body.error.currentYard], [409, { id: sul, name: "Sul" }]);
    await intacta(noSul, sul, "esperado diferente");
  });

  test("T-3c falha no evento ou na auditoria desfaz o pátio", async () => {
    for (const onde of ["auditoria", "evento"] as const) {
      const id = await novaOs({ yard_id: norte });
      falhar[onde] = true;
      try {
        const antes = falhas;
        const { status } = await trocar(empresa, id, sul, norte, "motivo");
        assert.ok(status >= 400, `${onde}: ${status}`);
        assert.equal(falhas, antes + 1, `${onde}: a falha foi injetada`);
      } finally {
        falhar[onde] = false;
      }
      await intacta(id, norte, `falha no ${onde}`);
    }
  });

  test("T-4 alcance tirado no meio do pedido: nada é gravado", async () => {
    const quem = await novaPessoa(h, org, "operator", { patios: [norte, sul] });
    const id = await novaOs({ yard_id: norte });
    const [r] = await comTrava(TRAVA_PESSOA, quem.userId, [() => trocar(quem, id, sul, norte, "motivo")], async (tx) => {
      // Sai só o pátio ATUAL da OS; o novo continua ao alcance, então só a conferência do atual barra.
      await tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: quem.userId, yard_id: norte } });
    });
    assert.notEqual(r!.status, 200, "o pedido lê o alcance depois de quem o tirou");
    await intacta(id, norte, "alcance tirado");
  });

  test("T-5 motivo, OS encerrada e mesmo pátio", async () => {
    const aberta = await novaOs({ yard_id: norte });
    for (const motivo of [undefined, "   "]) {
      assert.deepEqual(resposta(await trocar(empresa, aberta, sul, norte, motivo)), [422, "yard_change_reason_required"]);
    }
    await intacta(aberta, norte, "sem motivo");
    for (const status of ["completed", "cancelled"]) {
      const id = await novaOs({ yard_id: norte, status, ...(status === "cancelled" ? { financial_cancellation_decision: "zero" } : {}) });
      assert.deepEqual(resposta(await trocar(empresa, id, sul, norte, "motivo")), [409, "yard_change_closed_work_order"], status);
      await intacta(id, norte, status);
    }
    const mesmo = await trocar(empresa, aberta, norte, norte);
    assert.equal(mesmo.status, 200);
    await intacta(aberta, norte, "mesmo pátio");
  });

  test("campo com empresa inteira não lista pendentes nem recebe autorização de troca no detalhe", async () => {
    const antiga = await novaOs();
    const noNorte = await novaOs({ yard_id: norte });
    await admin.workOrder.updateMany({ where: { id: { in: [antiga, noNorte] } }, data: { assigned_operator_id: campo.userId } });
    const lista = await chamar(campo, "GET", "/work-orders?yard=none");
    assert.equal(lista.status, 403, "campo com empresa inteira não pode listar pendentes");
    for (const id of [antiga, noNorte]) {
      const detalhe = await chamar(campo, "GET", `/work-orders/${id}`);
      assert.equal(detalhe.status, 200);
      assert.equal(detalhe.body.data.mayChangeYard, false);
      const gerente = await chamar(empresa, "GET", `/work-orders/${id}`);
      assert.equal(gerente.status, 200);
      assert.equal(gerente.body.data.mayChangeYard, true);
    }
  });

  test("T-6 papel de campo e quem não edita OS recebem 403", async () => {
    const id = await novaOs();
    for (const [nome, quem] of [["campo", campo], ["sem work_orders:update", auditor]] as const) {
      assert.equal((await trocar(quem, id, norte, null)).status, 403, nome);
      await intacta(id, null, nome);
    }
  });

  const novaUnidade = async (default_yard_id: string | null) =>
    (await admin.authorityUnit.create({ data: { tenant_id: org, kind: "UOP", name: `Unidade ${randomUUID().slice(0, 8)}`, default_yard_id } })).id;
  const mudarPadrao = (unidade: string, body: Record<string, unknown>) => chamar(empresa, "PATCH", `/authority-units/${unidade}`, body);

  test("T-7 mudar o padrão da unidade não muda quem vê a OS antiga: ela fica com o padrão de antes", async () => {
    const unidade = await novaUnidade(norte);
    const antiga = await novaOs({ authority_unit_id: unidade });
    const gravada = await novaOs({ authority_unit_id: unidade, yard_id: leste });

    for (const body of [{ name: "Nome novo" }, { default_yard_id: norte }]) {
      assert.equal((await mudarPadrao(unidade, body)).status, 200, JSON.stringify(body));
      await intacta(antiga, null, "sem troca de padrão a OS não é tocada");
    }

    assert.equal((await mudarPadrao(unidade, { default_yard_id: sul })).status, 200);
    assert.equal(await patioDaOs(antiga), norte, "recebe o padrão ANTIGO");
    assert.equal(await patioDaOs(gravada), leste, "quem já tinha pátio não muda");
    const [evento] = await eventos(antiga);
    assert.equal((evento!.metadata as any).toYardId, norte);
    assert.equal((await chamar(doNorte, "GET", `/work-orders/${antiga}`)).status, 200);

    const semPadrao = await novaUnidade(null);
    const orfa = await novaOs({ authority_unit_id: semPadrao });
    assert.equal((await mudarPadrao(semPadrao, { default_yard_id: sul })).status, 200);
    await intacta(orfa, null, "sem padrão antigo, nada a fazer");
  });

  test("T-7b retirar o padrão é recusado sem tocar as OS; troca do padrão junto com completar não se sobrescreve", { timeout: 60_000 }, async () => {
    const unidade = await novaUnidade(norte);
    const antiga = await novaOs({ authority_unit_id: unidade });
    assert.deepEqual(resposta(await mudarPadrao(unidade, { default_yard_id: null })), [422, "authority_unit_yard_required"]);
    await intacta(antiga, null, "padrão retirado: recusado");

    const outra = await novaUnidade(norte);
    const id = await novaOs({ authority_unit_id: outra });
    const [completar, padrao] = await comTrava(TRAVA_OS, id, [() => trocar(empresa2, id, leste, null), () => mudarPadrao(outra, { default_yard_id: sul })]);
    assert.equal(padrao!.status, 200);
    const final = await patioDaOs(id);
    assert.deepEqual([completar!.status, final], completar!.status === 200 ? [200, leste] : [409, norte]);
    assert.equal((await eventos(id)).length, 1);
  });

  test("T-8 o rastreio do órgão mostra o pátio da OS; o da unidade só quando falta", async () => {
    const { withTenantRls } = await import("../src/database/rls.js");
    const { PrismaAuthorityRemovalTrackingRepository } = await import("../src/modules/authority/authority-removal-tracking.repository.js");
    const um = async (sql: string, ...values: unknown[]) => (await admin.$queryRawUnsafe<Array<{ id: string }>>(sql, ...values))[0]!.id;
    const unidade = await novaUnidade(norte);
    const viatura = await um(
      "INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, $2, 'Guincho') RETURNING id::text",
      org,
      `G${randomUUID().slice(0, 6)}`,
    );
    const credencial = await um(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id, status)
       VALUES ($1::uuid, 'Órgão', $2, 'test-hash', $3::uuid, 'ACTIVE') RETURNING id::text`,
      org,
      `cred-${randomUUID()}`,
      unidade,
    );
    const tracking = new PrismaAuthorityRemovalTrackingRepository(h.client);
    void withTenantRls;
    for (const [yard_id, esperado] of [[sul, "Sul"], [undefined, "Norte"]] as const) {
      const os = await novaOs({ authority_unit_id: unidade, ...(yard_id ? { yard_id } : {}) });
      const pedido = await um(
        `INSERT INTO authority_removal_requests (tenant_id, credential_id, work_order_id, plate, authority_unit_id, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'AAA0A00', $4::uuid, 'DISPATCHED') RETURNING photo_target_ref::text AS id`,
        org,
        credencial,
        os,
        unidade,
      );
      await um(
        `INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, tow_vehicle_id, status, metadata)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'on_route', '{}'::jsonb) RETURNING id::text`,
        org,
        os,
        campo.userId,
        viatura,
      );
      const achado = await tracking.findOwnTracking({ tenantId: org, credentialId: credencial, requestId: pedido });
      assert.equal(achado?.yardLabel, esperado);
      await admin.$executeRawUnsafe("DELETE FROM field_dispatches WHERE work_order_id = $1::uuid", os);
    }
  });

  test("T-9 lista sem pátio: só a empresa inteira, total igual ao do bloco, sugestão sem gravar", async () => {
    const unidade = await novaUnidade(sul);
    const sugerida = await novaOs({ authority_unit_id: unidade });
    await novaOs(); // uma segunda, para o total não se confundir com o tamanho da página
    const total = await admin.workOrder.count({ where: { tenant_id: org, yard_id: null } });
    assert.ok(total >= 2, "a fixture precisa de mais de uma OS sem pátio para o total valer");

    const pagina = await chamar(empresa, "GET", "/work-orders?yard=none&limit=1");
    const lista = await chamar(empresa, "GET", "/work-orders?yard=none&limit=100");
    assert.equal(pagina.status, 200);
    assert.equal((pagina.body.pagination ?? pagina.body.data.pagination).total, total, "o total não é o tamanho da página");
    assert.equal(itens(lista).length, total);
    assert.ok(itens(lista).every((item) => item.yardPending === true));
    const linha = itens(lista).find((item) => item.id === sugerida);
    assert.deepEqual(linha.suggestedYard, { id: sul, name: "Sul" });
    const detalhe = await chamar(empresa, "GET", `/work-orders/${sugerida}`);
    // A leitura segue o padrão da unidade (como antes desta mudança); quem diz que nada está gravado é `yardPending`.
    assert.deepEqual([detalhe.body.data.yardPending, detalhe.body.data.suggestedYard?.id], [true, sul]);
    await intacta(sugerida, null, "ler não grava a sugestão");

    for (const [nome, quem] of [["um pátio", doNorte], ["campo sem a empresa inteira", await novaPessoa(h, org, "field_technician", { patios: [norte] })]] as const) {
      const r = await chamar(quem, "GET", "/work-orders?yard=none");
      assert.equal(r.status, nome === "um pátio" ? 403 : r.status);
      assert.equal(r.status, 403, nome);
    }
    assert.equal((await chamar(empresa, "GET", "/work-orders?yard=todos")).status, 400);
  });
}
