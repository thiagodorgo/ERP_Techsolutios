import { completeQuoteFields } from "./helpers/service-quote-complete.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { Prisma } from "@prisma/client";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  montarSessaoReal,
  novaOrganizacao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { gravarAlcance, novaPessoa, type Alcance, type Pessoa } from "./helpers/work-order-yard.js";

// B-REQUISITOS-DE-CRIACAO (F1) — a OS só nasce com pátio, por todas as portas. Servidor real, login real, perfis e alcance
// lidos do Postgres sob papel sem superusuário e sem bypass de RLS. Nenhum cabeçalho de papel, usuário ou permissão, e nada
// depende do seed. Nas corridas, a ordem é provada pelo bloqueio no banco, nunca por espera fixa.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("B-REQUISITOS-DE-CRIACAO exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  const APP = buildApplicationName("os-patio-cria");
  const connectionString = withApplicationName(databaseUrl, APP);
  process.env.DATABASE_URL = connectionString;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Resposta = { readonly status: number; readonly body: any };
  type Mundo = {
    h: SessaoRealHarness;
    org: string;
    filial1: string;
    filial2: string;
    p1: string;
    p2: string;
    inativo: string;
    fora: string;
    unidade1: string;
    unidade2: string;
    unidadeSemPatio: string;
    unidadeInativa: string;
    catalogo: string;
    credencial: string;
    operador: Pessoa;
    gestor: Pessoa;
    despacho: Pessoa;
    financeiro: Pessoa;
    empresa: Pessoa;
  };

  let mundoPromise: Promise<Mundo> | undefined;
  let harness: SessaoRealHarness | undefined;
  const mundo = () => (mundoPromise ??= montar());
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  const alcancar = (m: Pick<Mundo, "h" | "org">, quem: Pick<Pessoa, "userId">, alcance: Alcance) => gravarAlcance(m.h.admin, m.org, quem.userId, alcance);
  const pessoa = (m: Pick<Mundo, "h" | "org">, papel: string, alcance: Alcance): Promise<Pessoa> => novaPessoa(m.h, m.org, papel, alcance);

  async function montar(): Promise<Mundo> {
    const h = (harness = await montarSessaoReal(connectionString));
    await assertApplicationNamePropagated(h.client, APP);
    const org = (await novaOrganizacao(h, "os-cria-1")).tenantId;
    const outraOrg = (await novaOrganizacao(h, "os-cria-2")).tenantId;
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const patio = async (tenant: string, filial: string, nome: string, active = true) =>
      (await h.admin.yard.create({ data: { tenant_id: tenant, branch_id: filial, name: nome, address: "Rua Sintética", active } })).id;
    const unidade = async (nome: string, patioId: string | null) =>
      (await h.admin.authorityUnit.create({ data: { tenant_id: org, kind: "UOP", name: nome, default_yard_id: patioId } })).id;
    const filial1 = await insertFilialSql(h.admin, org, { name: "Filial 1" });
    const filial2 = await insertFilialSql(h.admin, org, { name: "Filial 2" });
    const [p1, p2] = [await patio(org, filial1, "Pátio 1"), await patio(org, filial2, "Pátio 2")];
    const inativo = await patio(org, filial2, "Pátio desativado", false);
    const fora = await patio(outraOrg, await insertFilialSql(h.admin, outraOrg), "Pátio de fora");
    const [unidade1, unidade2] = [await unidade("Unidade 1", p1), await unidade("Unidade 2", p2)];
    const [unidadeSemPatio, unidadeInativa] = [await unidade("Unidade sem pátio", null), await unidade("Unidade de pátio desativado", inativo)];
    const catalogo = (await h.admin.serviceCatalog.create({ data: { tenant_id: org, name: "Remoção sintética", is_vehicle_service: true } })).id;
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética sem pátio é dado de
    // fixture (m.credencial entra só como FK do pedido — o pátio do chamado vem do yardId/authorityUnitId do pedir).
    const unidadeCredencial = await unidade("Unidade da credencial", null);
    const credencial = (
      await h.admin.authorityCredential.create({
        data: { tenant_id: org, username: `orgao-${randomUUID().slice(0, 8)}`, authority_name: "Órgão sintético", password_hash: "sintetico", authority_unit_id: unidadeCredencial },
      })
    ).id;
    const base = { h, org };
    return {
      h, org, filial1, filial2, p1, p2, inativo, fora, unidade1, unidade2, unidadeSemPatio, unidadeInativa, catalogo, credencial,
      operador: await pessoa(base, "operator", { patios: [p1] }),
      gestor: await pessoa(base, "manager", { patios: [p1] }),
      despacho: await pessoa(base, "field_dispatcher", { patios: [p1] }),
      financeiro: await pessoa(base, "finance", "empresa"),
      empresa: await pessoa(base, "operator", "empresa"),
    };
  }

  const chamar = async (m: Mundo, quem: Pessoa, method: string, caminho: string, body?: unknown): Promise<Resposta> => {
    const r = await requestJson(m.h.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers, ...(body === undefined ? {} : { body }) } as never);
    return { status: r.status, body: r.body };
  };
  const criar = (m: Mundo, quem: Pessoa, body: Record<string, unknown> = {}) => chamar(m, quem, "POST", "/work-orders", { service_details: { is_vehicle: false }, title: "Remoção sintética", ...body });
  const recusa = (r: Resposta) => [r.status, r.body.error?.reason];
  const contar = (m: Mundo) => m.h.admin.workOrder.count({ where: { tenant_id: m.org } });
  const patioGravado = async (m: Mundo, id: string) => (await m.h.admin.workOrder.findUniqueOrThrow({ where: { id }, select: { yard_id: true } })).yard_id;
  async function criada(m: Mundo, r: Resposta, yardId: string): Promise<string> {
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
    assert.equal(r.body.data.yardId, yardId);
    assert.equal(await patioGravado(m, r.body.data.id), yardId);
    return r.body.data.id;
  }
  const antiga = async (m: Mundo, dados: { unidade?: string | null; patio?: string; titulo?: string } = {}) =>
    (
      await m.h.admin.workOrder.create({
        data: {
          tenant_id: m.org, code: `ANT-${randomUUID().slice(0, 8)}`, title: dados.titulo ?? "OS de antes", service_details: { is_vehicle: false },
          authority_unit_id: dados.unidade ?? null, yard_id: dados.patio ?? null,
        },
      })
    ).id;
  const orcamento = async (m: Mundo, yardId: string | null = m.p1) =>
    (await m.h.admin.serviceQuote.create({ data: { ...completeQuoteFields(), yard_id: yardId, tenant_id: m.org, service_catalog_id: m.catalogo, frozen_unit_price: 10, frozen_total: 10 } })).id;
  const situacaoDoOrcamento = (m: Mundo, id: string) =>
    m.h.admin.serviceQuote.findUniqueOrThrow({ where: { id }, select: { status: true, created_work_order_id: true } });
  const RASCUNHO = { status: "draft", created_work_order_id: null };

  type Envio = { client_action_id: string; type: string; payload: Record<string, unknown> };
  const envio = (id: string, payload: Record<string, unknown> = {}): Envio => ({ client_action_id: id, type: "work_order.create", payload: { title: "OS do app", service_details: { is_vehicle: false }, ...payload } });
  async function enviar(m: Mundo, quem: Pessoa, ...actions: Envio[]): Promise<any> {
    const r = await chamar(m, quem, "POST", "/mobile/sync/work-order-actions", { actions });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    return r.body.data ?? r.body;
  }
  const recibos = (m: Mundo) => m.h.admin.mobileActionReceipt.findMany({ where: { tenant_id: m.org, action_type: "work_order.create" } });
  // O servidor reiniciado: nada em memória sobrevive, nem o recibo do envio nem o serviço montado.
  async function reiniciar(): Promise<void> {
    (await import("../src/modules/mobile/mobile-work-order-sync.js")).resetMobileWorkOrderSyncRuntimeForTests();
    (await import("../src/modules/work-orders/work-order.service.js")).resetWorkOrderRuntimeForTests();
  }

  test("postura: papel sem superusuário e sem bypass de RLS, serviços lendo o banco", async () => {
    const m = await mundo();
    const { env } = await import("../src/config/env.js");
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    assert.deepEqual(
      await m.h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      [{ rolsuper: false, rolbypassrls: false }],
    );
  });

  test("T-01 a OS nasce com o pátio da pessoa, e sem escolha entre vários é recusada", async () => {
    const m = await mundo();
    const { operador } = m;
    const { formatWorkOrderCode } = await import("../src/modules/work-orders/work-order.repository.js");

    await alcancar(m, operador, { patios: [m.p1] });
    await criada(m, await criar(m, operador), m.p1);
    for (const vazio of ["", null]) await criada(m, await criar(m, operador, { yard_id: vazio }), m.p1);
    assert.equal((await criar(m, operador, { yard_id: "não-é-uuid" })).status, 400);

    const antes = await contar(m);
    for (const alcance of [{ patios: [m.p1, m.p2] }, "empresa", "nenhum"] as const) {
      await alcancar(m, operador, alcance);
      const r = await criar(m, operador);
      assert.deepEqual(recusa(r), [422, "yard_required"], JSON.stringify(alcance));
      assert.equal(r.body.error.message, "Escolha o pátio responsável por esta ordem de serviço.");
    }
    assert.equal(await contar(m), antes, "a recusa não grava OS");

    await alcancar(m, operador, { patios: [m.p1, m.p2] });
    const escolhida = await criar(m, operador, { yard_id: m.p2.toUpperCase() });
    await criada(m, escolhida, m.p2);
    assert.equal(escolhida.body.data.code, formatWorkOrderCode(antes + 1), "nem gasta número");

    await alcancar(m, operador, { filiais: [m.filial2] });
    await criada(m, await criar(m, operador), m.p2); // a filial vale pelo único pátio ativo dela
    await alcancar(m, operador, { filiais: [m.filial2], patios: [m.p2] });
    await criada(m, await criar(m, operador), m.p2); // o mesmo pátio por dois caminhos conta uma vez
  });

  test("T-02 pátio que a pessoa não alcança é recusado do mesmo jeito", async () => {
    const m = await mundo();
    const { operador } = m;
    await alcancar(m, operador, { patios: [m.p1, m.inativo] });
    const antes = await contar(m);
    const inexistente = await criar(m, operador, { yard_id: randomUUID() });
    assert.deepEqual(recusa(inexistente), [422, "yard_not_available"]);
    for (const [nome, yard_id] of [["fora do alcance", m.p2], ["desativado", m.inativo], ["de outra organização", m.fora]] as const) {
      assert.deepEqual(await criar(m, operador, { yard_id }), inexistente, nome);
    }
    // A empresa inteira também não alcança pátio desativado nem de outra organização.
    for (const yard_id of [m.inativo, m.fora]) assert.deepEqual(await criar(m, m.empresa, { yard_id }), inexistente);
    assert.equal(await contar(m), antes);
  });

  test("T-03 quem cria a OS enxerga a OS", async () => {
    const m = await mundo();
    const vizinho = m.operador;
    await alcancar(m, vizinho, { patios: [m.p2] });
    for (const quem of [m.gestor, m.despacho]) {
      const criacao = await criar(m, quem);
      const id = await criada(m, criacao, m.p1);
      assert.equal("yardName" in criacao.body.data, false, "a resposta da escrita não traz o nome do pátio");
      const detalhe = await chamar(m, quem, "GET", `/work-orders/${id}`);
      assert.deepEqual([detalhe.status, detalhe.body.data.yardId, detalhe.body.data.yardName], [200, m.p1, "Pátio 1"]);
      const lista = await chamar(m, quem, "GET", "/work-orders?limit=100");
      const item = lista.body.items.find((os: { id: string }) => os.id === id);
      assert.deepEqual([item?.yardId, item?.yardName], [m.p1, "Pátio 1"]);
      assert.deepEqual(await chamar(m, vizinho, "GET", `/work-orders/${id}`), await chamar(m, vizinho, "GET", `/work-orders/${randomUUID()}`));
    }
    await alcancar(m, vizinho, { patios: [m.p1] });
    const id = await criada(m, await criar(m, vizinho), m.p1);
    assert.equal((await chamar(m, vizinho, "GET", `/work-orders/${id}`)).status, 200);
  });

  test("T-04 a cópia fica no pátio da OS copiada", async () => {
    const m = await mundo();
    const { operador } = m;
    const copiar = (id: string, body: Record<string, unknown> = {}) => chamar(m, operador, "POST", `/work-orders/${id}/duplicate`, body);
    await alcancar(m, operador, { patios: [m.p1, m.p2] });
    for (const [nome, fonte] of [["pátio próprio", await antiga(m, { patio: m.p1 })], ["só a unidade", await antiga(m, { unidade: m.unidade1 })]] as const) {
      const id = await criada(m, await copiar(fonte), m.p1);
      assert.equal((await chamar(m, operador, "GET", `/work-orders/${id}`)).status, 200, nome);
    }
    await criada(m, await copiar(await antiga(m, { patio: m.p1 }), { yard_id: m.p2 }), m.p2);

    await alcancar(m, operador, { patios: [m.p1] });
    const antes = await contar(m);
    const alheia = await antiga(m, { patio: m.p2 });
    const semPatio = await antiga(m);
    assert.deepEqual(await copiar(alheia), await copiar(randomUUID()), "a OS de outro pátio responde como a inexistente");
    assert.equal(await contar(m), antes + 2);

    const daEmpresa = (id: string, body: Record<string, unknown> = {}) => chamar(m, m.empresa, "POST", `/work-orders/${id}/duplicate`, body);
    assert.deepEqual(recusa(await daEmpresa(semPatio)), [422, "yard_required"]);
    await criada(m, await daEmpresa(semPatio, { yard_id: m.p1 }), m.p1);
  });

  test("T-05 orçamento aprovado só cria OS com pátio", async () => {
    const m = await mundo();
    const aprovar = (id: string, body: Record<string, unknown> = {}) => chamar(m, m.financeiro, "POST", `/service-quotes/${id}/approve`, { expected_version: 1, ...body });
    const quote = await orcamento(m, null);
    const antes = await contar(m);
    assert.deepEqual(recusa(await aprovar(quote)), [422, "quote_incomplete"]);
    const inativo = await orcamento(m, m.inativo);
    assert.deepEqual(recusa(await aprovar(inativo)), [422, "yard_not_available"]);
    assert.deepEqual([await situacaoDoOrcamento(m, quote), await contar(m)], [RASCUNHO, antes]);
    const completo = await orcamento(m, m.p2);
    const r = await aprovar(completo);
    assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body).slice(0, 300));
    const { status, created_work_order_id } = await situacaoDoOrcamento(m, completo);
    assert.equal(status, "approved");
    assert.equal(await patioGravado(m, created_work_order_id!), m.p2);

    // O pátio gravado continua sendo usado mesmo quando só há um pátio ativo.
    await m.h.admin.yard.update({ where: { id: m.p2 }, data: { active: false } });
    try {
      const outro = await orcamento(m);
      assert.ok((await aprovar(outro)).status < 300);
      assert.equal(await patioGravado(m, (await situacaoDoOrcamento(m, outro)).created_work_order_id!), m.p1);
    } finally {
      await m.h.admin.yard.update({ where: { id: m.p2 }, data: { active: true } });
    }
  });

  // decisoes-dono.md:3034 — sem pátio o pedido entra pendente; a OS nasce no aceite, com o pátio do chamado.
  test("T-06 o chamado do órgão leva o pátio para a OS e, sem pátio, entra pendente", async () => {
    const m = await mundo();
    const { PrismaAuthorityRemovalRepository } = await import("../src/modules/authority/authority-removal.repository.js");
    const repositorio = new PrismaAuthorityRemovalRepository(m.h.client);
    // D-DONO-2412-PEDIDO-DO-POLICIAL-NUNCA-REJEITADO: o pedido entra mesmo sem pátio; o serviço válido é da triagem.
    const perfil = await m.h.admin.jurisdictionProfile.create({ data: { tenant_id: m.org, name: "Perfil sintético de remoção", scope: "PUBLIC_AGREEMENT" } });
    const servico = await m.h.admin.serviceCatalog.create({ data: { tenant_id: m.org, name: "Remoção para triagem", service_type: "reboque", custody_profile_id: perfil.id } });
    const pedir = async (plate: string, dados: { yardId?: string; authorityUnitId?: string }) => {
      const r = await repositorio.createRemoval({
        tenantId: m.org, credentialId: m.credencial, plate, removalServiceCatalogId: servico.id, requestedAt: new Date(), ...dados,
      });
      const [chamado] = await m.h.admin.$queryRaw<Array<{ id: string; status: string; os: string | null; patio: string | null }>>`
        SELECT id::text, status, work_order_id::text AS os, yard_id::text AS patio FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND plate = ${plate}`;
      return { r, chamado };
    };
    const { completarEAceitar } = await import("./helpers/triagem-aceite.js");
    const aceitar = (id: string) => completarEAceitar(m.h.admin, m.org, id);
    const comPatio = await pedir("AAA1A11", { yardId: m.p2, authorityUnitId: m.unidade1 });
    assert.equal(await patioGravado(m, await aceitar(comPatio.chamado!.id)), m.p2, "o pátio do chamado vence o da unidade");
    const daUnidade = await pedir("BBB1B11", { authorityUnitId: m.unidade1 });
    assert.equal(await patioGravado(m, await aceitar(daUnidade.chamado!.id)), m.p1);

    const antes = await contar(m);
    for (const [plate, authorityUnitId] of [["CCC1C11", m.unidadeSemPatio], ["DDD1D11", m.unidadeInativa], ["EEE1E11", undefined]] as const) {
      const { r, chamado } = await pedir(plate, { authorityUnitId });
      assert.deepEqual([r.created, chamado?.status, chamado?.os, chamado?.patio], [true, "OPEN", null, null], plate);
    }
    assert.equal(await contar(m), antes, "nenhuma OS sem pátio");
  });

  test("T-07 app sem pátio vira conflito e o reenvio com pátio entra", async () => {
    const m = await mundo();
    const { operador } = m;
    const antesRecibos = (await recibos(m)).length;
    await alcancar(m, operador, { patios: [m.p1] });
    const unico = await enviar(m, operador, envio(randomUUID()));
    assert.equal(await patioGravado(m, unico.accepted[0].work_order_id), m.p1, "um pátio só: o app antigo não muda");

    await alcancar(m, operador, { patios: [m.p1, m.p2] });
    const antes = await contar(m);
    const id = `envio-${randomUUID()}`;
    const lote = await enviar(m, operador, envio(id), envio(randomUUID(), { yard_id: m.fora }), envio(randomUUID(), { yard_id: m.p1 }));
    assert.deepEqual([lote.accepted.length, lote.conflicts.length, lote.rejected.length], [1, 2, 0], "o resto do lote segue");
    const [semPatio, alheio] = lote.conflicts;
    assert.deepEqual(
      [semPatio.client_action_id, semPatio.conflict.conflict_type, semPatio.conflict.next_action, semPatio.error.message],
      [id, "yard_required", "choose_work_order_yard", "Escolha o pátio responsável por esta ordem de serviço."],
    );
    assert.equal(alheio.conflict.conflict_type, "yard_not_available");
    assert.deepEqual([await contar(m), (await recibos(m)).length], [antes + 1, antesRecibos + 2], "conflito não grava OS nem recibo");

    const comPatio = envio(id, { yard_id: m.p2 });
    const aceito = await enviar(m, operador, comPatio);
    const os = aceito.accepted[0].work_order_id as string;
    assert.equal(await patioGravado(m, os), m.p2);

    await reiniciar();
    const depois = await enviar(m, operador, comPatio);
    assert.deepEqual([depois.accepted.length, depois.already_applied[0]?.work_order_id, depois.already_applied[0]?.server_state?.id], [0, os, os]);
    const diferente = await enviar(m, operador, envio(id, { yard_id: m.p2, title: "Outro título" }));
    assert.deepEqual([diferente.conflicts[0]?.conflict.conflict_type, diferente.conflicts[0]?.conflict.server_id], ["idempotency_payload_mismatch", os]);
    const deOutro = await enviar(m, m.empresa, comPatio);
    assert.equal(deOutro.conflicts[0]?.conflict.conflict_type, "action_owned_by_other_actor");
    assert.doesNotMatch(JSON.stringify(deOutro), new RegExp(os), "a outra pessoa não fica sabendo qual é a OS");

    // Quem perdeu o pátio ainda confirma o envio, mas não recebe os dados da OS, com ou sem reinício.
    await alcancar(m, operador, { patios: [m.p1] });
    for (const recomecar of [async () => undefined, reiniciar]) {
      await recomecar();
      const [repetido] = (await enviar(m, operador, comPatio)).already_applied;
      assert.deepEqual([repetido?.work_order_id, repetido?.server_state], [os, undefined]);
    }
    assert.equal(await contar(m), antes + 2);

    // Dois envios ao mesmo tempo: o segundo espera o recibo do primeiro e devolve a mesma OS.
    await reiniciar();
    const dobrado = envio(`envio-${randomUUID()}`);
    const resultados = await segurandoAGravacao(m, async () => {
      const primeiro = enviar(m, operador, dobrado);
      await esperarBloqueio(m, GRAVACAO_DA_OS, "o primeiro envio, com o recibo gravado");
      const segundo = enviar(m, operador, dobrado);
      await esperarBloqueio(m, 'INSERT INTO "public"."mobile_action_receipts"', "o segundo, esperando o recibo");
      return [primeiro, segundo];
    });
    const aceitos = resultados.flatMap((r) => r.accepted);
    const repetidos = resultados.flatMap((r) => r.already_applied);
    assert.deepEqual([aceitos.length, repetidos.length], [1, 1], JSON.stringify(resultados).slice(0, 600));
    assert.equal(repetidos[0].work_order_id, aceitos[0].work_order_id);
    assert.deepEqual([await contar(m), (await recibos(m)).length], [antes + 3, antesRecibos + 4]);
  });

  test("T-08 OS antiga segue a unidade e OS nova segue o próprio pátio", async () => {
    const m = await mundo();
    const { operador: doP1, gestor: doP2 } = m;
    await alcancar(m, doP1, { patios: [m.p1] });
    await alcancar(m, doP2, { patios: [m.p2] });
    const { buildPrismaFieldDispatchWorkOrderScopeResolver } = await import("../src/modules/field-dispatch/field-dispatch-allocation-scope.js");
    const alocacao = async (id: string) => (await buildPrismaFieldDispatchWorkOrderScopeResolver(m.h.client)(m.org, id)).yardId;
    const ve = async (quem: Pessoa, id: string) => (await chamar(m, quem, "GET", `/work-orders/${id}`)).status === 200;

    const marca = `mistura-${randomUUID().slice(0, 8)}`;
    const [velhas, novas]: [string[], string[]] = [[], []];
    for (let volta = 0; volta < 3; volta += 1) {
      velhas.push(await antiga(m, { unidade: m.unidade1, titulo: marca }));
      novas.push(await antiga(m, { unidade: m.unidade1, patio: m.p1, titulo: marca }));
      await antiga(m, { unidade: m.unidade1, patio: m.p2, titulo: marca }); // pátio próprio diferente do padrão da unidade
      await antiga(m, { titulo: marca });
    }
    const paginas = async (quem: Pessoa) => {
      const porOffset: string[] = [];
      let total = 0;
      for (let offset = 0; offset < 20; offset += 2) {
        const { body } = await chamar(m, quem, "GET", `/work-orders?search=${marca}&limit=2&offset=${offset}`);
        total = body.pagination.total;
        if (body.items.length === 0) break;
        porOffset.push(...body.items.map((os: { id: string }) => os.id));
      }
      const porCursor: string[] = [];
      let cursor = "";
      do {
        const { body } = await chamar(m, quem, "GET", `/work-orders?search=${marca}&limit=2&paginate=cursor${cursor && `&cursor=${cursor}`}`);
        porCursor.push(...body.items.map((os: { id: string }) => os.id));
        cursor = body.pagination.nextCursor ?? "";
      } while (cursor);
      return { total, porOffset: porOffset.sort(), porCursor: porCursor.sort() };
    };
    const conjunto = (...ids: string[]) => ({ total: ids.length, porOffset: [...ids].sort(), porCursor: [...ids].sort() });

    assert.deepEqual(await paginas(doP1), conjunto(...velhas, ...novas));
    assert.deepEqual([await alocacao(velhas[0]!), await alocacao(novas[0]!)], [m.p1, m.p1]);
    await m.h.admin.authorityUnit.update({ where: { id: m.unidade1 }, data: { default_yard_id: m.p2 } });
    try {
      assert.deepEqual(await paginas(doP1), conjunto(...novas), "a nova fica no pátio dela; a antiga segue a unidade, como antes");
      assert.deepEqual([await ve(doP1, novas[0]!), await ve(doP2, novas[0]!)], [true, false]);
      assert.deepEqual([await ve(doP1, velhas[0]!), await ve(doP2, velhas[0]!)], [false, true]);
      assert.deepEqual([await alocacao(velhas[0]!), await alocacao(novas[0]!)], [m.p2, m.p1]);
    } finally {
      await m.h.admin.authorityUnit.update({ where: { id: m.unidade1 }, data: { default_yard_id: m.p1 } });
      await alcancar(m, doP2, { patios: [m.p1] });
    }
  });

  test("T-09 nenhuma porta grava OS sem pátio (carga do sistema antigo)", async () => {
    const m = await mundo();
    const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
    const repositorio = new PrismaLegacyImportRepository(m.h.client);
    const lote = await repositorio.createBatch(m.org, {
      sourceSnapshot: "sintetico-os-patio", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    const mapa = (sourceTable: string, sourceKey: string, targetModel: string, targetId: string) =>
      repositorio.putRecordMap(m.org, { sourceSystem: "patio_legacy", sourceTable, sourceKey, targetModel, targetId, relationType: "1:1", importBatchId: lote.id });
    await mapa("patios", "4", "Yard", m.p1);
    await mapa("patios", "5", "Yard", m.inativo);
// B-ORGAO-NASCE-COM-PATIO: setor e delegacia não têm pátio no sistema antigo. Na carga real, eles
    // JÁ existem no ERP com pátio (posto por pessoa) e o mapa legado os aponta; o reimport preserva
    // esse pátio. A origem do teste semeia esse caminho real para o setor (st_id 6) e a delegacia (de_id 7).
    const setor6 = (await m.h.admin.authorityUnit.create({ data: { tenant_id: m.org, kind: "SETOR", name: "Setor sintético", default_yard_id: m.p1 } })).id;
    const delegacia7 = (await m.h.admin.authorityUnit.create({ data: { tenant_id: m.org, kind: "DELEGACIA", name: "Delegacia sintética", parent_unit_id: setor6, default_yard_id: m.p1 } })).id;
    await mapa("setores", "6", "AuthorityUnit", setor6);
    await mapa("delegacias", "7", "AuthorityUnit", delegacia7);
    const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
      .replace(/\r\n/g, "\n").trim().split("\n").slice(1)
      .map((linha) => { const c = linha.split(";"); return { itemId: c[0]!, description: c[3]!, usage: c[5]! }; });
    // Toda coluna do sistema antigo tem de vir na linha; as que o caso não usa vêm vazias.
    const vazia = (tabela: string) => Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith(`${tabela}.`)).map(({ itemId }) => [itemId.slice(tabela.length + 1), null]));
    const autoridade = (au_id: number, refs: Record<string, number>) => ({ ...vazia("autoridades"), au_id, au_empresa: 0, au_descricao: `Agente ${au_id}`, au_orgao: 0, au_delegacia: 0, au_uop: 0, au_setor: 0, au_apagado: "N", ...refs });
    const chamado = (at_id: number, at_autoridade: number, aberto: boolean) => ({
      ...vazia("atendimento"), at_id, at_empresa: 0, at_data: "2026-01-15", at_hora: "10:30", at_autoridade,
      at_aberto: aberto ? "S" : "N", at_em_atendimento: aberto ? "S" : "N", at_chegou: aberto ? "N" : "F",
    });
    const carga = () => repositorio.projectM09Foundation!(m.org, {
      sourceSystem: "patio_legacy", importBatchId: lote.id, inventory, sourceOrganizationMap: {},
      authorityUnitRows: {
        sectorRows: [{ st_id: 6, st_descricao: "Setor sintético", st_apagado: "N" }],
        delegaciaRows: [{ de_id: 7, de_nome: "Delegacia sintética", de_setor: 6, de_apagado: "N" }],
        uopRows: [
          { uop_id: 5, uop_nome: "UOP com pátio", uop_delegacia: 7, uop_patio: 4, uop_apagado: "N" },
          { uop_id: 6, uop_nome: "UOP de pátio desativado", uop_delegacia: 7, uop_patio: 5, uop_apagado: "N" },
        ],
      },
      autoridadeRows: [autoridade(1, { au_delegacia: 7, au_uop: 5 }), autoridade(2, { au_delegacia: 7 }), autoridade(3, { au_uop: 6 })],
      atendimentoRows: [chamado(901, 1, true), chamado(902, 2, true), chamado(903, 3, true), chamado(904, 3, false)],
    } as never);
    const os = async (chave: number) =>
      m.h.admin.workOrder.findFirst({ where: { tenant_id: m.org, code: `LEG-CHM-${chave}` }, select: { yard_id: true, authority_unit: { select: { name: true } } } });
    const naEspera = () => m.h.admin.legacyImportIssue.count({ where: { tenant_id: m.org, source_table: "atendimento", issue_code: "ORPHAN_PARENT" } });

    const primeira = await carga();
    assert.deepEqual([primeira.units, primeira.credentials], [3, 2],
      "setor e delegacia (já com pátio no mapa) e a UOP de pátio ativo entram; a UOP 6 de pátio inativo fica segurada");
    assert.equal(primeira.removalCalls, 2);
    assert.deepEqual(await os(901), { yard_id: m.p1, authority_unit: { name: "Delegacia sintética" } }, "o chamado da autoridade com delegacia de pátio ativo nasce");
    assert.deepEqual(await os(902), { yard_id: m.p1, authority_unit: { name: "Delegacia sintética" } }, "a delegacia com pátio também resolve o chamado aberto");
    assert.deepEqual([await os(903), await os(904)], [null, null], "o chamado aberto da UOP inativa espera e o encerrado fica no acervo");
    // O que ficou segurado não some dos números: a UOP 6 não virou cadastro e a espera está gravada.
    assert.equal(await m.h.admin.authorityUnit.count({ where: { tenant_id: m.org, kind: "UOP", name: "UOP de pátio desativado" } }), 0, "a unidade de pátio inativo não vira cadastro");
    assert.equal(await m.h.admin.legacyImportIssue.count({ where: { tenant_id: m.org, source_table: "uop", reason: "Pátio padrão inativo." } }), 1, "a unidade de pátio inativo fica segurada");
    assert.equal(await naEspera(), 1, "só o chamado aberto da autoridade sem unidade entra na espera");
    const heldCall = await m.h.admin.legacyImportIssue.findFirstOrThrow({
      where: { tenant_id: m.org, source_table: "atendimento", issue_code: "ORPHAN_PARENT" },
    });
    const { legacyIssueKeyRef } = await import("../src/modules/legacy-import/legacy-import-issues.service.js");
    assert.equal(heldCall.source_key_ref, legacyIssueKeyRef("patio_legacy", "atendimento", "903"));
    assert.equal(await m.h.admin.historicalRecord.count({ where: { tenant_id: m.org, source_table: "atendimento" } }), 4, "o original dos quatro está guardado");

    // Reimport: o pátio que a pessoa pôs na delegacia fica; a OS já criada segue como está.
    await m.h.admin.authorityUnit.updateMany({ where: { tenant_id: m.org, name: "Delegacia sintética" }, data: { default_yard_id: m.p2 } });
    const segunda = await carga();
    assert.equal(segunda.removalCalls, 2);
    assert.equal((await m.h.admin.authorityUnit.findFirstOrThrow({ where: { tenant_id: m.org, name: "Delegacia sintética" }, select: { default_yard_id: true } })).default_yard_id, m.p2, "o reimport preserva o pátio posto por pessoa");
    assert.deepEqual([(await os(901))?.yard_id, (await os(902))?.yard_id, await os(903)], [m.p1, m.p1, null], "OS já criada segue como está");
  });

  test("T-09b unidade sem pátio fica segurada e não vira cadastro", async () => {
    const m = await mundo();
    const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
    const repositorio = new PrismaLegacyImportRepository(m.h.client);
    const lote = await repositorio.createBatch(m.org, {
      sourceSnapshot: "sintetico-setor-sem-patio", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
      .replace(/\r\n/g, "\n").trim().split("\n").slice(1)
      .map((linha) => { const c = linha.split(";"); return { itemId: c[0]!, description: c[3]!, usage: c[5]! }; });
    const carga = () => repositorio.projectM09Foundation!(m.org, {
      sourceSystem: "patio_legacy", importBatchId: lote.id, inventory, sourceOrganizationMap: {},
      authorityUnitRows: {
        sectorRows: [{ st_id: 61, st_descricao: "Setor sem pátio", st_apagado: "N" }],
        delegaciaRows: [],
        uopRows: [],
      },
      autoridadeRows: [],
      atendimentoRows: [],
    } as never);

    const primeira = await carga();
    assert.equal(primeira.units, 0, "o setor sem pátio não nasce");
    assert.equal(await m.h.admin.authorityUnit.count({ where: { tenant_id: m.org, kind: "SETOR", name: "Setor sem pátio" } }), 0, "a unidade sem pátio não vira cadastro");
    assert.equal(await m.h.admin.legacyImportIssue.count({ where: { tenant_id: m.org, source_table: "setores", reason: "Unidade sem pátio no sistema antigo." } }), 1, "a unidade sem pátio fica segurada");
  });

  // ---- Corridas: a retirada entre a escolha e a gravação ----

  type Tx = Prisma.TransactionClient;
  const GRAVACAO_DA_OS = 'INSERT INTO "public"."work_orders"';
  const LEITURA_DA_PESSOA = "SELECT id FROM users WHERE";
  const LEITURA_DO_PATIO = "SELECT id FROM yards WHERE";
  const esperarBloqueio = (m: Mundo, fragment: string, label: string) => waitForOwnBlockedStatement(m.h.admin, { applicationName: APP, fragment, label });

  // Segura a próxima gravação de OS da organização: outra transação tem o mesmo número, ainda sem confirmar. No fim ela desiste.
  class Desistir extends Error {}
  async function segurandoAGravacao<T extends readonly Promise<any>[]>(m: Mundo, acao: () => Promise<T>): Promise<any[]> {
    const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
    const code = await new PrismaWorkOrderRepository(m.h.admin).nextCode(m.org);
    let pedidos: T | undefined;
    await m.h.admin
      .$transaction(async (tx) => {
        await tx.workOrder.create({ data: { tenant_id: m.org, code, title: "Número ocupado", yard_id: m.p1 } });
        pedidos = await acao();
        throw new Desistir();
      }, { timeout: 30_000 })
      .catch((error: unknown) => { if (!(error instanceof Desistir)) throw error; });
    return Promise.all(pedidos!);
  }
  const travarPessoa = (m: Mundo, tx: Tx, userId: string) =>
    tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${m.org}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE /* retirada */`;
  async function tirarDoP1(m: Mundo, tx: Tx, userId: string): Promise<void> {
    await travarPessoa(m, tx, userId);
    await tx.userAccessScope.deleteMany({ where: { tenant_id: m.org, user_id: userId, OR: [{ yard_id: m.p1 }, { scope_type: "ORGANIZATION" }] } });
    await tx.userAccessScope.deleteMany({ where: { tenant_id: m.org, user_id: userId, yard_id: m.p2 } });
    await tx.userAccessScope.create({ data: { tenant_id: m.org, user_id: userId, scope_type: "YARD", yard_id: m.p2, created_by: userId, updated_by: userId } });
  }
  // A retirada já foi escrita, sem confirmar; o pedido escolheu o pátio pelo que está confirmado e para na conferência.
  async function comRetiradaNoMeio<T>(m: Mundo, retirar: (tx: Tx) => Promise<unknown>, fragment: string, pedir: () => Promise<T>): Promise<T> {
    let pedido: Promise<T> | undefined;
    await m.h.admin.$transaction(async (tx) => {
      await retirar(tx);
      pedido = pedir();
      await esperarBloqueio(m, fragment, "a criação, conferindo o pátio na hora de gravar");
    }, { timeout: 30_000 });
    return pedido!;
  }

  test("T-13 alcance ou pátio retirado no meio da criação não deixa a OS nascer", { timeout: 180_000 }, async () => {
    const m = await mundo();
    const { operador, financeiro } = m;
    const fonte = await antiga(m, { patio: m.p1 });
    const quote = await orcamento(m);
    const administrador = await pessoa(m, "tenant_admin", "nenhum");
    const antes = [await contar(m), (await recibos(m)).length];
    const nada = async (nome: string) => assert.deepEqual([await contar(m), (await recibos(m)).length], antes, `${nome}: nada gravado pela metade`);

    const portas: ReadonlyArray<readonly [string, () => Promise<Resposta>]> = [
      ["console", () => criar(m, operador, { yard_id: m.p1 })],
      ["cópia", () => chamar(m, operador, "POST", `/work-orders/${fonte}/duplicate`, {})],
    ];
    for (const [nome, pedir] of portas) {
      await alcancar(m, operador, { patios: [m.p1, m.p2] });
      const r = await comRetiradaNoMeio(m, (tx) => tirarDoP1(m, tx, operador.userId), LEITURA_DA_PESSOA, pedir);
      assert.deepEqual(recusa(r), [422, "yard_not_available"], nome);
      await nada(nome);
    }

    await alcancar(m, operador, { patios: [m.p1, m.p2] });
    const doApp = await comRetiradaNoMeio(m, (tx) => tirarDoP1(m, tx, operador.userId), LEITURA_DA_PESSOA, () => enviar(m, operador, envio(randomUUID(), { yard_id: m.p1 })));
    assert.deepEqual([doApp.accepted.length, doApp.conflicts[0]?.conflict.conflict_type], [0, "yard_not_available"]);
    await nada("app");

    await alcancar(m, financeiro, "empresa");
    const aprovacao = await comRetiradaNoMeio(m, (tx) => tirarDoP1(m, tx, financeiro.userId), LEITURA_DA_PESSOA, () =>
      chamar(m, financeiro, "POST", `/service-quotes/${quote}/approve`, { expected_version: 1 }));
    assert.deepEqual([recusa(aprovacao), await situacaoDoOrcamento(m, quote)], [[422, "yard_not_available"], RASCUNHO]);
    await nada("orçamento");
    await alcancar(m, financeiro, "empresa");

    const semPerfil = await comRetiradaNoMeio(m, async (tx) => {
      await travarPessoa(m, tx, administrador.userId);
      await tx.userRoleAssignment.deleteMany({ where: { tenant_id: m.org, user_id: administrador.userId } });
    }, LEITURA_DA_PESSOA, () => criar(m, administrador, { yard_id: m.p1 }));
    assert.deepEqual(recusa(semPerfil), [422, "yard_not_available"], "perfil de administrador retirado");
    await nada("perfil");

    await alcancar(m, operador, { patios: [m.p1, m.p2] });
    try {
      const desativado = await comRetiradaNoMeio(m, (tx) => tx.yard.update({ where: { id: m.p1 }, data: { active: false } }), LEITURA_DO_PATIO, () => criar(m, operador, { yard_id: m.p1 }));
      assert.deepEqual(recusa(desativado), [422, "yard_not_available"], "pátio desativado");
      await nada("pátio");
    } finally {
      await m.h.admin.yard.update({ where: { id: m.p1 }, data: { active: true } });
    }

    // A ordem inversa: a criação conferiu primeiro. A OS fica, e a retirada espera por ela.
    let retirada: Promise<unknown> | undefined;
    const [criacao] = await segurandoAGravacao(m, async () => {
      const pedido = criar(m, operador, { yard_id: m.p1 });
      await esperarBloqueio(m, GRAVACAO_DA_OS, "a criação, já com o pátio conferido");
      retirada = m.h.admin.$transaction((tx) => tirarDoP1(m, tx, operador.userId), { timeout: 30_000 });
      await esperarBloqueio(m, "/* retirada */", "a retirada, esperando a criação terminar");
      return [pedido];
    });
    const id = await criada(m, criacao, m.p1);
    await retirada;
    assert.equal((await chamar(m, operador, "GET", `/work-orders/${id}`)).status, 404, "dali em diante vale a retirada");
  });

  test("T-13 a espera tem prazo, e o número repetido recomeça a criação inteira", { timeout: 60_000 }, async () => {
    const m = await mundo();
    const { operador } = m;
    await alcancar(m, operador, { patios: [m.p1] });
    const antes = await contar(m);
    let demorado: Resposta | undefined;
    await m.h.admin.$transaction(async (tx) => {
      await travarPessoa(m, tx, operador.userId);
      demorado = await criar(m, operador);
    }, { timeout: 30_000 });
    assert.deepEqual(recusa(demorado!), [503, "work_order_create_busy"]);
    assert.equal(await contar(m), antes);

    const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
    const code = await new PrismaWorkOrderRepository(m.h.admin).nextCode(m.org);
    let pedido: Promise<Resposta> | undefined;
    await m.h.admin.$transaction(async (tx) => {
      await tx.workOrder.create({ data: { tenant_id: m.org, code, title: "Número ocupado", yard_id: m.p1 } });
      pedido = criar(m, operador);
      await esperarBloqueio(m, GRAVACAO_DA_OS, "a criação com o mesmo número");
    }, { timeout: 30_000 });
    const r = await pedido!;
    const id = await criada(m, r, m.p1);
    assert.notEqual(r.body.data.code, code);
    assert.deepEqual([await contar(m), await m.h.admin.workOrderEvent.count({ where: { work_order_id: id } })], [antes + 2, 1]);
  });

  test("T-14 administrador da plataforma e gestor do grupo seguem o acesso gravado", async () => {
    const m = await mundo();
    const os = await antiga(m, { patio: m.p1 });
    for (const papel of ["platform_admin", "manager"]) {
      const quem = papel === "manager" ? m.gestor : await pessoa(m, papel, "nenhum");
      await alcancar(m, quem, "nenhum");
      const lista = await chamar(m, quem, "GET", "/work-orders?limit=100");
      assert.deepEqual([lista.status, lista.body.items], [200, []], `${papel}: sem acesso gravado, lista vazia`);
      assert.equal((await chamar(m, quem, "GET", `/work-orders/${os}`)).status, 404, papel);
      const opcoes = await chamar(m, quem, "GET", "/work-orders/options/yards");
      assert.deepEqual([opcoes.status, opcoes.body], [200, { data: { yards: [] } }], papel);
      assert.deepEqual(recusa(await criar(m, quem)), [422, "yard_required"], papel);
      assert.deepEqual(recusa(await criar(m, quem, { yard_id: m.p1 })), [422, "yard_not_available"], papel);

      await alcancar(m, quem, "empresa");
      assert.equal((await chamar(m, quem, "GET", `/work-orders/${os}`)).status, 200, papel);
      const id = await criada(m, await criar(m, quem, { yard_id: m.p2 }), m.p2);
      const ids = (await chamar(m, quem, "GET", "/work-orders?limit=100")).body.items.map((item: { id: string }) => item.id);
      assert.ok(ids.includes(os) && ids.includes(id), papel);
    }
    await alcancar(m, m.gestor, { patios: [m.p1] });
  });
}
