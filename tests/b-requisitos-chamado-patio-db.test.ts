import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";

// B-REQUISITOS-DE-CRIACAO, emenda J1154-G1 — o órgão sem pátio ativo é recusado à vista, a empresa é avisada e a origem fecha.
// Console com login real; portal com sessão assinada e o serviço que a produção monta. Tudo lido do Postgres sob papel sem
// superusuário e sem bypass de RLS. Nas corridas, a ordem é provada pelo bloqueio no banco, nunca por espera fixa.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("B-REQUISITOS-DE-CRIACAO (chamado) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  const APP = buildApplicationName("chamado-patio");
  const connectionString = withApplicationName(databaseUrl, APP);
  process.env.DATABASE_URL = connectionString;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Resposta = { readonly status: number; readonly body: any };
  type Mundo = {
    h: SessaoRealHarness;
    org: string;
    outraOrg: string;
    filial: string;
    p1: string;
    inativo: string;
    fora: string;
    catalogo: string;
    portal: string;
    administrador: Pessoa;
  };

  const RECUSADO = {
    error: {
      code: "YARD_UNAVAILABLE",
      message: "Pedido NÃO registrado: sua unidade está sem pátio de atendimento. Ligue para a empresa responsável pelo guincho.",
    },
  };

  let mundoPromise: Promise<Mundo> | undefined;
  let harness: SessaoRealHarness | undefined;
  let servidorDoPortal: Server | undefined;
  const mundo = () => (mundoPromise ??= montar());
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (servidorDoPortal) await closeServer(servidorDoPortal);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function montar(): Promise<Mundo> {
    const h = (harness = await montarSessaoReal(connectionString));
    await assertApplicationNamePropagated(h.client, APP);
    const org = (await novaOrganizacao(h, "chamado-1")).tenantId;
    const outraOrg = (await novaOrganizacao(h, "chamado-2")).tenantId;
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const filial = await insertFilialSql(h.admin, org, { name: "Filial 1" });
    const base = { h, org, filial };
    const p1 = await patio(base, "Pátio 1");
    const inativo = await patio(base, "Pátio desativado", false);
    const fora = await patio({ h, org: outraOrg, filial: await insertFilialSql(h.admin, outraOrg) }, "Pátio de fora");
    // O catálogo que faz o pedido virar OS: um serviço ativo com perfil de custódia.
    const [perfil] = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${org}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`;
    const [catalogo] = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO service_catalog (tenant_id, name, service_type, is_active, custody_profile_id)
      VALUES (${org}::uuid, 'Remoção sintética', 'reboque', true, ${perfil!.id}::uuid) RETURNING id::text`;

    // O portal é de uma organização só, a da instalação. Aqui ela nasce no teste.
    const { env } = await import("../src/config/env.js");
    (env as { PORTAL_TENANT_ID: string }).PORTAL_TENANT_ID = org;
    const { createPortalApp } = await import("../src/portal-app.js");
    servidorDoPortal = createPortalApp().listen(0);
    return {
      ...base, outraOrg, p1, inativo, fora, catalogo: catalogo!.id,
      portal: await getBaseUrl(servidorDoPortal),
      administrador: await novaPessoa(h, org, "tenant_admin", "empresa"),
    };
  }

  type Base = Pick<Mundo, "h" | "org" | "filial">;
  const patio = async (m: Base, nome: string, active = true) =>
    (await m.h.admin.yard.create({ data: { tenant_id: m.org, branch_id: m.filial, name: nome, address: "Rua Sintética", active } })).id;
  const unidade = async (m: Pick<Mundo, "h" | "org">, patioId: string | null, nome = "Unidade sintética") =>
    (await m.h.admin.authorityUnit.create({ data: { tenant_id: m.org, kind: "UOP", name: nome, default_yard_id: patioId } })).id;
  // Já com o aviso de localização aceito: sem ele o portal nem chega ao pedido.
  const credencial = async (m: Pick<Mundo, "h" | "org">, unidadeId: string | null, status = "ACTIVE") => {
    const { AUTHORITY_LOCATION_NOTICE_VERSION } = await import("../src/modules/authority/authority-location-notice.js");
    const criada = await m.h.admin.authorityCredential.create({
      data: {
        tenant_id: m.org, username: `orgao-${randomUUID().slice(0, 8)}`, authority_name: "Órgão sintético", password_hash: "sintetico", authority_unit_id: unidadeId, status,
        location_notice_version: AUTHORITY_LOCATION_NOTICE_VERSION, location_notice_accepted_at: new Date(),
      },
    });
    return criada.id;
  };
  const placa = () => randomUUID().replace(/\W/g, "").slice(0, 7).toUpperCase();

  async function pedir(m: Mundo, credencialId: string, plate: string, extra: Record<string, unknown> = {}): Promise<Resposta> {
    const { signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
    const { env } = await import("../src/config/env.js");
    const sessao = await signAuthoritySession({ credentialId: credencialId }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET });
    const r = await fetch(`${m.portal}/portal/v1/authority/removals`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${sessao}` },
      body: JSON.stringify({ plate, location: "Rua do Fato, 10", ...extra }),
    });
    return { status: r.status, body: await r.json() };
  }
  const chamados = (m: Mundo, plate: string) =>
    m.h.admin.$queryRaw<Array<{ status: string; os: string | null; patio: string | null }>>`
      SELECT status, work_order_id::text AS os, yard_id::text AS patio FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND plate = ${plate}`;
  const contar = (m: Mundo) => m.h.admin.workOrder.count({ where: { tenant_id: m.org } });
  const patioDaOs = async (m: Mundo, id: string) => (await m.h.admin.workOrder.findUniqueOrThrow({ where: { id }, select: { yard_id: true } })).yard_id;
  const chamar = async (m: Mundo, method: string, caminho: string, body?: unknown, quem = m.administrador): Promise<Resposta> => {
    const r = await requestJson(m.h.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers, ...(body === undefined ? {} : { body }) } as never);
    return { status: r.status, body: r.body };
  };
  const recusa = (r: Resposta) => [r.status, r.body.error?.reason];
  const avisos = (m: Mundo, tenantId = m.org) =>
    m.h.admin.notification.findMany({ where: { tenant_id: tenantId, type: "authority.removal_refused" }, orderBy: { created_at: "asc" } });

  test("postura: papel sem superusuário e sem bypass de RLS", async () => {
    const m = await mundo();
    assert.deepEqual(await m.h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`, [{ rolsuper: false, rolbypassrls: false }]);
  });

  test("T-15 pedido sem pátio ativo é recusado e nada fica gravado", async () => {
    const m = await mundo();
    const comPatio = await credencial(m, await unidade(m, m.p1));
    const semPatio = [
      ["pátio desativado", await credencial(m, await unidade(m, m.inativo))],
      ["unidade sem pátio", await credencial(m, await unidade(m, null))],
      ["credencial sem unidade", await credencial(m, null)],
    ] as const;

    // Placa que já tem chamado aberto por outro órgão: a recusa não pode dizer nada sobre ela.
    const aberta = placa();
    assert.deepEqual(await pedir(m, comPatio, aberta), { status: 200, body: { data: { received: true } } });
    const [doOutro] = await chamados(m, aberta);
    assert.ok(doOutro?.os);

    for (const comCatalogo of [true, false]) {
      await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: comCatalogo } });
      try {
        for (const [nome, credencialId] of semPatio) {
          const antes = await contar(m);
          const nova = placa();
          assert.deepEqual(await pedir(m, credencialId, nova), { status: 422, body: RECUSADO }, `${nome}, catálogo ${comCatalogo}`);
          assert.deepEqual(await pedir(m, credencialId, aberta), { status: 422, body: RECUSADO }, `${nome}: mesma resposta para placa com chamado aberto`);
          assert.deepEqual([await chamados(m, nova), await chamados(m, aberta), await contar(m)], [[], [doOutro], antes], nome);
        }
      } finally {
        await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: true } });
      }
    }

    const registros = await m.h.admin.portalAccessLog.findMany({ where: { tenant_id: m.org, action: "REMOVAL_REQUESTED" } });
    assert.equal(registros.filter((registro) => registro.outcome === "YARD_UNAVAILABLE").length, 12);
    assert.equal(JSON.stringify(registros, (_, valor) => (typeof valor === "bigint" ? String(valor) : valor)).includes(aberta), false, "a placa não vai para o registro de acesso");
  });

  test("T-17 o aviso chega só a quem pode corrigir", async () => {
    const m = await mundo();
    const pessoa = (papel: string, alcance: Parameters<typeof novaPessoa>[3], org = m.org) => novaPessoa(m.h, org, papel, alcance);
    const chave = await ensurePermission(m.h.admin, "authority_credentials:manage");
    const conceder = (userId: string, effect: "allow" | "deny", expires_at = new Date(Date.now() + 3_600_000)) =>
      m.h.admin.userPermissionGrant.create({
        data: { tenant_id: m.org, user_id: userId, permission_id: chave.id, effect, reason: "Teste", created_by: userId, updated_by: userId, starts_at: new Date(Date.now() - 60_000), expires_at },
      });
    const porPerfil = await pessoa("tenant_admin", "nenhum"); // administrador sem acesso gravado vale como empresa inteira
    const porConcessao = await pessoa("operator", "empresa");
    await conceder(porConcessao.userId, "allow");
    const deUmPatio = await pessoa("tenant_admin", { patios: [m.p1] });
    const negado = await pessoa("tenant_admin", "empresa");
    await conceder(negado.userId, "deny");
    const inativo = await pessoa("tenant_admin", "empresa");
    await m.h.admin.user.update({ where: { id: inativo.userId }, data: { status: "inactive" } });
    const semChave = await pessoa("operator", "empresa");
    const vencida = await pessoa("operator", "empresa");
    await conceder(vencida.userId, "allow", new Date(Date.now() - 1_000));
    const deFora = await pessoa("tenant_admin", "empresa", m.outraOrg);

    const semPatio = await credencial(m, await unidade(m, null, "Unidade do aviso"));
    const placaDoAviso = placa();
    const doPedido = async (plate: string) => (await avisos(m)).filter((aviso) => aviso.message.includes(plate));
    assert.equal((await pedir(m, semPatio, placaDoAviso, { legalBasis: "Fundamento reservado" })).status, 422);
    const primeiros = await doPedido(placaDoAviso);
    assert.deepEqual(
      primeiros.map((aviso) => aviso.recipient_user_id).sort(),
      [m.administrador.userId, porPerfil.userId, porConcessao.userId].sort(),
      "só quem tem a chave e a empresa inteira",
    );
    for (const fora of [deUmPatio, negado, inativo, semChave, vencida, deFora]) assert.equal(primeiros.some((aviso) => aviso.recipient_user_id === fora.userId), false);
    const [aviso] = primeiros;
    assert.equal(aviso!.title, "Pedido de remoção recusado: unidade sem pátio");
    for (const parte of ["Órgão sintético", "Unidade do aviso", placaDoAviso, "Rua do Fato, 10", "Fale com o órgão e defina o pátio da unidade."]) assert.ok(aviso!.message.includes(parte), parte);
    assert.equal(aviso!.action_url, "/cadastros/credenciais-autoridade");
    assert.doesNotMatch(JSON.stringify(primeiros), /Fundamento reservado/);

    await pedir(m, semPatio, placaDoAviso);
    assert.equal((await doPedido(placaDoAviso)).length, 3, "a mesma placa no mesmo dia avisa uma vez");
    const outraPlaca = placa();
    await pedir(m, semPatio, outraPlaca);
    assert.equal((await doPedido(outraPlaca)).length, 3);
    assert.equal((await avisos(m, m.outraOrg)).length, 0);

    // Se o aviso falhar, a resposta ao órgão é a mesma.
    const { createRemovalRefusalNotice } = await import("../src/modules/authority/authority-removal-refusal.notice.js");
    const quebrado = createRemovalRefusalNotice({
      readAudience: async () => { throw new Error("banco fora"); },
      notifications: async () => { throw new Error("sino fora"); },
    });
    await quebrado({ tenantId: m.org, credentialId: semPatio, plate: placa(), address: undefined, reason: "yard_unavailable", refusedAt: new Date() });
  });

  test("T-18 definido o pátio, a mesma placa abre uma OS só", async () => {
    const m = await mundo();
    const unidadeId = await unidade(m, null);
    const [primeira, segunda] = [await credencial(m, unidadeId), await credencial(m, unidadeId)];
    const plate = placa();
    const antes = await contar(m);
    assert.equal((await pedir(m, primeira, plate)).status, 422);
    assert.equal((await chamar(m, "PATCH", `/authority-units/${unidadeId}`, { default_yard_id: m.p1 })).status, 200);
    assert.equal(await contar(m), antes, "nenhuma OS nasce sozinha do pedido recusado");

    const respostas = await Promise.all([pedir(m, primeira, plate), pedir(m, segunda, plate)]);
    assert.deepEqual(respostas.map((r) => r.status), [200, 200]);
    const gravados = await chamados(m, plate);
    assert.equal(gravados.length, 1);
    assert.deepEqual([gravados[0]!.status, gravados[0]!.patio], ["OPEN", m.p1], "o chamado leva o pátio");
    assert.equal(await patioDaOs(m, gravados[0]!.os!), m.p1);
    assert.equal((await pedir(m, primeira, plate)).status, 200);
    assert.deepEqual([await chamados(m, plate), await contar(m)], [gravados, antes + 1], "o pedido seguinte não cria outra");
  });

  test("T-19 órgão ativo não fica sem pátio pela porta da frente", async () => {
    const m = await mundo();
    const ativo = async (id: string) => (await m.h.admin.yard.findUniqueOrThrow({ where: { id }, select: { active: true } })).active;

    // Desativar o pátio
    const usado = await patio(m, "Pátio de órgão ativo");
    const unidadeDele = await unidade(m, usado);
    const [ativa, suspensa] = [await credencial(m, unidadeDele), await credencial(m, unidadeDele, "SUSPENDED")];
    const desativacao = await chamar(m, "PATCH", `/yards/${usado}`, { active: false });
    assert.deepEqual(recusa(desativacao), [409, "yard_serves_authority_units"]);
    assert.equal(desativacao.body.error.message, "Este pátio atende unidades de órgãos com acesso ativo. Troque o pátio delas ou suspenda as credenciais em Credenciais da autoridade antes de desativar.");
    assert.equal(await ativo(usado), true);
    assert.equal((await chamar(m, "PATCH", `/yards/${usado}`, { name: "Pátio renomeado", active: true })).status, 200);

    // Retirar ou trocar o pátio da unidade
    const definir = (default_yard_id: string | null) => chamar(m, "PATCH", `/authority-units/${unidadeDele}`, { default_yard_id });
    assert.deepEqual(recusa(await definir(null)), [422, "authority_unit_yard_required"]);
    for (const alheio of [m.inativo, m.fora, randomUUID()]) assert.deepEqual(recusa(await definir(alheio)), [422, "yard_not_available"]);
    assert.equal((await chamar(m, "PATCH", `/authority-units/${unidadeDele}`, { name: "Unidade renomeada" })).status, 200);
    for (const alheio of [m.inativo, m.fora]) {
      assert.deepEqual(recusa(await chamar(m, "POST", "/authority-units", { kind: "UOP", name: "Unidade nova", default_yard_id: alheio })), [422, "yard_not_available"]);
    }
assert.deepEqual(recusa(await chamar(m, "POST", "/authority-units", { kind: "ORGAO", name: "Órgão sem pátio" })), [422, "authority_unit_yard_required"], "criar unidade sem pátio é recusado como a edição");
    assert.equal((await chamar(m, "POST", "/authority-units", { kind: "ORGAO", name: "Órgão raiz", default_yard_id: m.p1 })).status, 201, "a unidade sem credencial nasce, mas com pátio");

    // Reativar e criar credencial
    const reativar = (id: string) => chamar(m, "POST", `/authority-credentials/${id}/reactivate`);
    const unidadeInativa = await unidade(m, m.inativo);
    assert.deepEqual(recusa(await reativar(await credencial(m, null, "SUSPENDED"))), [400, "authority_unit_required"]);
    for (const unidadeId of [unidadeInativa, await unidade(m, null)]) {
      const parada = await credencial(m, unidadeId, "SUSPENDED");
      assert.deepEqual(recusa(await reativar(parada)), [400, "authority_unit_yard_required"]);
      assert.equal((await m.h.admin.authorityCredential.findUniqueOrThrow({ where: { id: parada } })).status, "SUSPENDED");
    }
    assert.deepEqual(recusa(await reativar(await credencial(m, null, "REVOKED"))), [409, "revoked_is_terminal"]);
    const criacao = await chamar(m, "POST", "/authority-credentials", {
      authority_name: "Órgão novo", authority_unit_name: "Unidade nova", yard_id: m.inativo,
      agent_phone: "11988887777", agent_email: "agente@example.com", username: `novo-${randomUUID().slice(0, 8)}`,
    });
    assert.deepEqual(recusa(criacao), [422, "yard_not_available"]);
    assert.equal((await reativar(suspensa)).status, 200);

    // O console diz qual é o pátio da unidade
    await credencial(m, unidadeInativa);
    const lista = (await chamar(m, "GET", "/authority-credentials")).body.data as Array<{ id: string; authorityUnitId: string | null; authorityUnitYard: unknown }>;
    const doConsole = (unidadeId: string | null) => lista.find((item) => item.authorityUnitId === unidadeId)!.authorityUnitYard;
    assert.deepEqual([doConsole(unidadeDele), doConsole(unidadeInativa), doConsole(null)], [{ name: "Pátio renomeado", active: true }, { name: "Pátio desativado", active: false }, null]);

    // Sem credencial ativa, o pátio desativa; já desativado, continua editável
    for (const id of [ativa, suspensa]) assert.equal((await chamar(m, "POST", `/authority-credentials/${id}/suspend`)).status, 200);
    assert.equal((await chamar(m, "PATCH", `/yards/${usado}`, { active: false })).status, 200);
    assert.equal(await ativo(usado), false);
    assert.equal((await chamar(m, "PATCH", `/yards/${m.inativo}`, { name: "Pátio desativado", active: false })).status, 200, "pátio já desativado, com credencial ativa, segue editável");
  });

  test("T-22 sem um único serviço de remoção o pedido é recusado", async () => {
    const m = await mundo();
    const credencialId = await credencial(m, await unidade(m, m.p1));
    const corpo = { error: { code: "REMOVAL_UNAVAILABLE", message: "Pedido NÃO registrado: não foi possível abrir o atendimento. Ligue para a empresa responsável pelo guincho." } };
    const { custody_profile_id } = await m.h.admin.serviceCatalog.findUniqueOrThrow({ where: { id: m.catalogo } });
    const aberta = placa();
    assert.equal((await pedir(m, credencialId, aberta)).status, 200);
    const semServico = async (nome: string) => {
      const [plate, antes] = [placa(), await contar(m)];
      assert.deepEqual(await pedir(m, credencialId, plate), { status: 422, body: corpo }, nome);
      assert.deepEqual(await pedir(m, credencialId, aberta), { status: 422, body: corpo }, `${nome}: mesma resposta para placa com chamado aberto`);
      assert.deepEqual([await chamados(m, plate), await contar(m)], [[], antes], nome);
      const doPedido = (await avisos(m)).filter((aviso) => aviso.message.includes(plate));
      assert.ok(doPedido.length > 0 && doPedido.every((aviso) => aviso.message.includes("um único serviço de remoção ligado à custódia; avise o suporte")), nome);
      return plate;
    };
    await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: false } });
    let plate: string;
    try {
      plate = await semServico("nenhum serviço");
    } finally {
      await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: true } });
    }
    const segundo = await m.h.admin.serviceCatalog.create({ data: { tenant_id: m.org, name: "Outra remoção", custody_profile_id } });
    try {
      await semServico("dois serviços");
    } finally {
      await m.h.admin.serviceCatalog.delete({ where: { id: segundo.id } });
    }
    assert.equal((await pedir(m, credencialId, plate)).status, 200, "configurado o serviço, o mesmo pedido entra");
    assert.ok((await chamados(m, plate))[0]?.os);
  });

  test("T-23 encerrada a OS, a mesma placa abre outra", async () => {
    const m = await mundo();
    const credencialId = await credencial(m, await unidade(m, m.p1));
    const situacoes = async (plate: string) => (await chamados(m, plate)).map((chamado) => chamado.status).sort();
    const primeira = async (plate: string) => {
      assert.equal((await pedir(m, credencialId, plate)).status, 200);
      return (await chamados(m, plate))[0]!.os!;
    };

    for (const [status, chamado] of [["completed", "DISPATCHED"], ["cancelled", "CANCELLED"], ["rejected", "CANCELLED"]] as const) {
      const plate = placa();
      const os = await primeira(plate);
      await m.h.admin.workOrder.update({ where: { id: os }, data: { status, ...(status === "cancelled" ? { financial_cancellation_decision: "keep" } : {}) } });
      const antes = await contar(m);
      // Três pedidos juntos: o índice único deixa passar um só.
      const respostas = await Promise.all([1, 2, 3].map(() => pedir(m, credencialId, plate)));
      assert.deepEqual(respostas.map((r) => r.status), [200, 200, 200], status);
      assert.deepEqual([await situacoes(plate), await contar(m)], [[chamado, "OPEN"].sort(), antes + 1], status);
      const nova = (await chamados(m, plate)).find((item) => item.status === "OPEN")!;
      assert.ok(nova.os && nova.os !== os, status);
    }

    // Chamado antigo gravado sem OS: ninguém o via; o próximo pedido o encerra e abre a OS.
    const antigo = placa();
    await m.h.admin.$executeRaw`INSERT INTO authority_removal_requests (tenant_id, credential_id, plate) VALUES (${m.org}::uuid, ${credencialId}::uuid, ${antigo})`;
    await primeira(antigo);
    assert.deepEqual(await situacoes(antigo), ["CANCELLED", "OPEN"]);

    // OS em andamento: continua sendo pedido repetido, em qualquer etapa.
    for (const status of ["open", "assigned", "on_site", "in_progress", "paused"]) {
      const plate = placa();
      const os = await primeira(plate);
      await m.h.admin.workOrder.update({ where: { id: os }, data: { status } });
      const antes = await contar(m);
      assert.equal((await pedir(m, credencialId, plate)).status, 200);
      assert.deepEqual([(await chamados(m, plate)).map((chamado) => [chamado.status, chamado.os]), await contar(m)], [[["OPEN", os]], antes], status);
    }
  });

  test("T-24 administrador sem acesso gravado define o pátio da unidade", async () => {
    const m = await mundo();
    const unidadeId = await unidade(m, null);
    const definir = (quem: Pessoa) => chamar(m, "PATCH", `/authority-units/${unidadeId}`, { default_yard_id: m.p1 }, quem);
    const deUmPatio = await novaPessoa(m.h, m.org, "tenant_admin", { patios: [m.p1] });
    assert.deepEqual(recusa(await definir(deUmPatio)), [403, "org_scope_forbidden"], "acesso gravado de um pátio continua valendo");
    const semAcesso = await novaPessoa(m.h, m.org, "tenant_admin", "nenhum");
    assert.equal((await definir(semAcesso)).status, 200);
    const outro = await chamar(m, "POST", "/authority-units", { kind: "UOP", name: "Unidade do administrador", default_yard_id: m.p1 }, semAcesso);
    assert.equal(outro.status, 201);
  });

  test("T-21 desativar o pátio durante o pedido não perde o pedido", { timeout: 120_000 }, async () => {
    const m = await mundo();
    const esperar = (fragment: string, label: string) => waitForOwnBlockedStatement(m.h.admin, { applicationName: APP, fragment, label });
    const daVez = await patio(m, "Pátio da corrida");
    const credencialId = await credencial(m, await unidade(m, daVez));
    const desativar = async () => await m.h.admin.$executeRaw`UPDATE yards SET active = false WHERE id = ${daVez}::uuid /* desativação */`;

    // Pedido primeiro: já escolheu o pátio e está gravando a OS. A desativação espera, pela tela e por fora dela.
    const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
    const code = await new PrismaWorkOrderRepository(m.h.admin).nextCode(m.org);
    class Desistir extends Error {}
    const primeira = placa();
    let pedido: Promise<Resposta> | undefined;
    let pelaTela: Promise<Resposta> | undefined;
    let porFora: Promise<number> | undefined;
    await m.h.admin
      .$transaction(async (tx) => {
        await tx.workOrder.create({ data: { tenant_id: m.org, code, title: "Número ocupado", yard_id: m.p1 } });
        pedido = pedir(m, credencialId, primeira);
        await esperar('INSERT INTO "public"."work_orders"', "o pedido, já com o pátio escolhido");
        pelaTela = chamar(m, "PATCH", `/yards/${daVez}`, { active: false });
        await esperar("FOR NO KEY UPDATE", "a desativação pela tela, esperando o pedido");
        porFora = desativar();
        await esperar("/* desativação */", "a desativação por fora, esperando o pedido");
        throw new Desistir();
      }, { timeout: 60_000 })
      .catch((error: unknown) => { if (!(error instanceof Desistir)) throw error; });
    assert.equal((await pedido!).status, 200);
    const [gravado] = await chamados(m, primeira);
    assert.equal(await patioDaOs(m, gravado!.os!), daVez);
    assert.deepEqual(recusa(await pelaTela!), [409, "yard_serves_authority_units"]);
    assert.equal(await porFora!, 1);

    // Desativação primeiro, ainda sem confirmar: o pedido espera e é recusado, sem deixar chamado.
    await m.h.admin.yard.update({ where: { id: daVez }, data: { active: true } });
    const segunda = placa();
    const antes = await contar(m);
    await m.h.admin.$transaction(async (tx) => {
      await tx.yard.update({ where: { id: daVez }, data: { active: false } });
      pedido = pedir(m, credencialId, segunda);
      await esperar("FOR SHARE OF y", "o pedido, conferindo o pátio");
    }, { timeout: 60_000 });
    assert.deepEqual(await pedido!, { status: 422, body: RECUSADO });
    assert.deepEqual([await chamados(m, segunda), await contar(m)], [[], antes]);
  });
}
