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
import { completarEAceitar } from "./helpers/triagem-aceite.js";
import { novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";

// B-REQUISITOS-DE-CRIACAO, emenda J1154-G1 — o órgão sem pátio ativo não fica assim pela porta da frente. Desde decisoes-dono.md:3034 o
// pedido dele não é mais recusado: entra pendente, a empresa é avisada e completa; a OS nasce no aceite.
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

  const RECEBIDO = { status: 200, body: { data: { received: true, joined: false } } };
  const JUNTADO = { status: 200, body: { data: { received: true, joined: true } } };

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
  const credencial = async (m: Pick<Mundo, "h" | "org">, unidadeId: string, status = "ACTIVE") => {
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
    const body = await r.json();
    // A referência opaca das fotos muda a cada pedido: conferida aqui, sai da comparação.
    if (r.status === 200) {
      assert.match(String(body.data?.photoTargetRef), /^[0-9a-f-]{36}$/);
      delete body.data.photoTargetRef;
    }
    return { status: r.status, body };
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
  const aceitar = async (m: Mundo, plate: string) => {
    const [aberto] = await m.h.admin.$queryRaw<Array<{ id: string }>>`
      SELECT id::text FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND plate = ${plate} AND status = 'OPEN'`;
    return completarEAceitar(m.h.admin, m.org, aberto!.id);
  };
  const recusa = (r: Resposta) => [r.status, r.body.error?.reason];
  const avisos = (m: Mundo, tenantId = m.org) =>
    m.h.admin.notification.findMany({ where: { tenant_id: tenantId, type: "authority.removal_requested" }, orderBy: { created_at: "asc" } });

  test("postura: papel sem superusuário e sem bypass de RLS", async () => {
    const m = await mundo();
    assert.deepEqual(await m.h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`, [{ rolsuper: false, rolbypassrls: false }]);
  });

  test("T-15 pedido sem pátio ativo entra pendente, sem pátio e sem OS", async () => {
    const m = await mundo();
    const comPatio = await credencial(m, await unidade(m, m.p1));
    const semPatio = [
      ["pátio desativado", await credencial(m, await unidade(m, m.inativo))],
      // F13 (credential_unit_not_null): "credencial sem unidade" converte-se em unidade sem pátio — fica IGUAL
      // ao caso acima (mesmo instrumento, mesmas verificações); a repetição foi retirada (clcadastc-2812, resposta 2).
      ["unidade sem pátio", await credencial(m, await unidade(m, null))],
    ] as const;

    // Placa que já tem chamado aberto por outro órgão: a resposta não pode dizer nada sobre ela.
    const aberta = placa();
    assert.deepEqual(await pedir(m, comPatio, aberta), RECEBIDO);

    for (const comCatalogo of [true, false]) {
      await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: comCatalogo } });
      try {
        for (const [nome, credencialId] of semPatio) {
          const antes = await contar(m);
          const nova = placa();
          assert.deepEqual(await pedir(m, credencialId, nova), RECEBIDO, `${nome}, catálogo ${comCatalogo}`);
          if (comCatalogo) assert.deepEqual(await pedir(m, credencialId, aberta), RECEBIDO, `${nome}: mesma resposta para placa com chamado aberto`);
          assert.deepEqual([await chamados(m, nova), await contar(m)], [[{ status: "OPEN", os: null, patio: null }], antes], nome);
        }
      } finally {
        await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: true } });
      }
    }
    assert.equal((await chamados(m, aberta)).filter((chamado) => chamado.status === "OPEN").length, 1, "um pedido aberto por placa");

    const registros = await m.h.admin.portalAccessLog.findMany({ where: { tenant_id: m.org, action: "REMOVAL_REQUESTED" } });
    // 7 = 1 (comPatio) + 2 casos × 2 (catálogo ativo) + 2 casos × 1 (catálogo inativo); eram 10 com o 3º caso duplicado.
    assert.ok(registros.length >= 7 && registros.every((registro) => registro.outcome === "AUTHORIZED"));
    assert.equal(JSON.stringify(registros, (_, valor) => (typeof valor === "bigint" ? String(valor) : valor)).includes(aberta), false, "a placa não vai para o registro de acesso");
  });

  test("T-17 o aviso chega só a quem pode completar e aceitar", async () => {
    const m = await mundo();
    const pessoa = (papel: string, alcance: Parameters<typeof novaPessoa>[3], org = m.org) => novaPessoa(m.h, org, papel, alcance);
    const chave = await ensurePermission(m.h.admin, "authority_removals:receive");
    const conceder = (userId: string, effect: "allow" | "deny", expires_at = new Date(Date.now() + 3_600_000)) =>
      m.h.admin.userPermissionGrant.create({
        data: { tenant_id: m.org, user_id: userId, permission_id: chave.id, effect, reason: "Teste", created_by: userId, updated_by: userId, starts_at: new Date(Date.now() - 60_000), expires_at },
      });
    const porPerfil = await pessoa("tenant_admin", "nenhum"); // administrador sem acesso gravado vale como empresa inteira
    const porConcessao = await pessoa("viewer", "empresa");
    await conceder(porConcessao.userId, "allow");
    const deUmPatio = await pessoa("tenant_admin", { patios: [m.p1] });
    const negado = await pessoa("tenant_admin", "empresa");
    await conceder(negado.userId, "deny");
    const inativo = await pessoa("tenant_admin", "empresa");
    await m.h.admin.user.update({ where: { id: inativo.userId }, data: { status: "inactive" } });
    const semChave = await pessoa("viewer", "empresa");
    const vencida = await pessoa("viewer", "empresa");
    await conceder(vencida.userId, "allow", new Date(Date.now() - 1_000));
    const deFora = await pessoa("tenant_admin", "empresa", m.outraOrg);

    const semPatio = await credencial(m, await unidade(m, null, "Unidade do aviso"));
    const placaDoAviso = placa();
    const doPedido = async (plate: string) => (await avisos(m)).filter((aviso) => aviso.message.includes(plate));
    assert.equal((await pedir(m, semPatio, placaDoAviso, { legalBasis: "Fundamento reservado", ownerName: "Nome Que Não Vaza" })).status, 200);
    const criados = [m.administrador, porPerfil, porConcessao, deUmPatio, negado, inativo, semChave, vencida, deFora].map((quem) => quem.userId);
    const primeiros = await doPedido(placaDoAviso);
    assert.deepEqual(
      primeiros.map((aviso) => aviso.recipient_user_id).filter((id) => criados.includes(id)).sort(),
      [m.administrador.userId, porPerfil.userId, porConcessao.userId].sort(),
      "pedido sem pátio: só quem tem a chave e a empresa inteira",
    );
    for (const fora of [deUmPatio, negado, inativo, semChave, vencida, deFora]) assert.equal(primeiros.some((aviso) => aviso.recipient_user_id === fora.userId), false);
    const [aviso] = primeiros;
    assert.equal(aviso!.title, "Pedido novo para completar");
    for (const parte of ["Órgão sintético", "Unidade do aviso", placaDoAviso, "Rua do Fato, 10", "Complete os dados e aceite o pedido."]) assert.ok(aviso!.message.includes(parte), parte);
    assert.equal(aviso!.action_url, "/patios/pedidos");
    assert.doesNotMatch(JSON.stringify(primeiros), /Fundamento reservado|Nome Que Não Vaza/);

    await pedir(m, semPatio, placaDoAviso);
    assert.equal((await doPedido(placaDoAviso)).length, primeiros.length, "o pedido que se junta não repete o aviso de pedido novo");
    const outraPlaca = placa();
    await pedir(m, semPatio, outraPlaca);
    assert.equal((await doPedido(outraPlaca)).length, primeiros.length);
    assert.equal((await avisos(m, m.outraOrg)).length, 0);

    // Se o aviso falhar, a resposta ao órgão é a mesma.
    const { createRemovalTriageNotice } = await import("../src/modules/authority/authority-removal-triage.notice.js");
    const quebrado = createRemovalTriageNotice({
      readAudience: async () => { throw new Error("banco fora"); },
      notifications: async () => { throw new Error("sino fora"); },
    });
    await quebrado({ kind: "created", tenantId: m.org, credentialId: semPatio, callId: randomUUID(), plate: placa(), yardIds: [], contentYardId: null, occurredAt: new Date() });
  });

  test("T-18 dois pedidos da mesma placa dão um chamado, e o aceite uma OS só", async () => {
    const m = await mundo();
    const unidadeId = await unidade(m, null);
    const [primeira, segunda] = [await credencial(m, unidadeId), await credencial(m, unidadeId)];
    const plate = placa();
    const antes = await contar(m);
    assert.equal((await chamar(m, "PATCH", `/authority-units/${unidadeId}`, { default_yard_id: m.p1 })).status, 200);
    const respostas = await Promise.all([pedir(m, primeira, plate), pedir(m, segunda, plate)]);
    assert.deepEqual(respostas.map((r) => r.status), [200, 200]);
    const abertos = (await chamados(m, plate)).filter((chamado) => chamado.status === "OPEN");
    assert.deepEqual(abertos, [{ status: "OPEN", os: null, patio: m.p1 }], "um chamado, com o pátio da unidade");
    assert.equal(await contar(m), antes, "nenhuma OS nasce sozinha do pedido");
    assert.equal(await patioDaOs(m, await aceitar(m, plate)), m.p1);
    assert.equal((await pedir(m, primeira, plate)).status, 200);
    assert.equal(await contar(m), antes + 1, "o pedido seguinte não cria outra");
  });

  test("T-53/T-54: troca os vínculos, audita a configuração e usa a seleção da sessão no pedido", async () => {
    const m = await mundo();
    const second = await patio(m, "Pátio auxiliar da unidade");
    const id = await unidade(m, m.p1);
    const url = "/authority-units/" + id + "/yards";
    const semChave = await novaPessoa(m.h, m.org, "viewer", "empresa");
    const leitor = await novaPessoa(m.h, m.org, "legacy_yard_operator", "empresa");
    const restrito = await novaPessoa(m.h, m.org, "tenant_admin", { patios: [m.p1] });
    const troca = { yardIds: [second], defaultYardId: second };
    assert.equal((await chamar(m, "GET", url, undefined, semChave)).status, 403);
    assert.equal((await chamar(m, "GET", url, undefined, leitor)).status, 200);
    for (const pessoa of [semChave, leitor]) {
      assert.equal((await chamar(m, "PUT", url, troca, pessoa)).status, 403);
    }
    // As portas de vínculos são DA_ORGANIZACAO. O serviço exige alcance integral.
    assert.deepEqual(recusa(await chamar(m, "GET", url, undefined, restrito)), [403, "org_scope_forbidden"]);
    assert.deepEqual(recusa(await chamar(m, "PUT", url, troca, restrito)), [403, "org_scope_forbidden"]);
    assert.equal((await chamar(m, "GET", url)).body.data.defaultYardId, m.p1);
    const updated = await chamar(m, "PUT", url, { yardIds: [m.p1, second] });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.data.items.filter((yard: { selected: boolean }) => yard.selected)
      .map((yard: { id: string }) => yard.id).sort(), [m.p1, second].sort());
    const audit = () => m.h.admin.auditLog.count({
      where: { tenant_id: m.org, entity_id: id, action: "authority_unit.yards_replaced" },
    });
    assert.equal(await audit(), 1);
    assert.equal((await chamar(m, "PUT", url, { yardIds: [m.p1, m.inativo] })).status, 422);
    assert.equal(await audit(), 1);
    assert.deepEqual((await chamar(m, "GET", url)).body, updated.body);

    const credentialId = await credencial(m, id);
    const { signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
    const { env } = await import("../src/config/env.js");
    const session = await signAuthoritySession({ credentialId }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET });
    const response = await fetch(m.portal + "/portal/v1/authority/yards", {
      headers: { authorization: "Bearer " + session },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: {
      items: [{ id: m.p1, name: "Pátio 1" }, { id: second, name: "Pátio auxiliar da unidade" }],
      defaultYardId: m.p1, canUploadPhotos: false,
    } });

    const selected = placa();
    assert.deepEqual(await pedir(m, credentialId, selected, { yardId: second }), RECEBIDO);
    assert.deepEqual(await chamados(m, selected), [{ status: "OPEN", os: null, patio: second }]);
    assert.equal((await chamar(m, "PUT", url, { yardIds: [m.p1] })).status, 200);
    const oldLink = await m.h.admin.authorityUnitYard.findFirstOrThrow({
      where: { tenant_id: m.org, unit_id: id, yard_id: second },
    });
    assert.equal(oldLink.is_active, false);
    const stale = placa();
    assert.deepEqual(await pedir(m, credentialId, stale, { yardId: second }), RECEBIDO);
    assert.deepEqual(await chamados(m, stale), [{ status: "OPEN", os: null, patio: null }]);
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
    const semPatio = await unidade(m, null);
    // F13 (credential_unit_not_null): "reativar suspensa sem unidade" ficou inalcançável — o estado não existe mais,
    // nem via SQL. Prova na origem: o banco recusa gravar credencial sem unidade (23502 em authority_unit_id).
    // A guarda do produto (requireActiveYard → authority_unit_required) fica.
    await assert.rejects(
      m.h.admin.$executeRaw`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status) VALUES (${m.org}::uuid, 'Órgão sintético', ${`sem-unidade-${randomUUID().slice(0, 8)}`}, 'sintetico', 'ACTIVE')`,
      (error: unknown) => {
        const texto = `${(error as { message?: string }).message ?? ""} ${JSON.stringify((error as { meta?: unknown }).meta ?? null)}`;
        assert.match(texto, /23502/, `esperava o SQLSTATE 23502, veio: ${texto.slice(0, 200)}`);
        assert.match(texto, /authority_unit_id/, `esperava a coluna authority_unit_id, veio: ${texto.slice(0, 200)}`);
        return true;
      },
    );
    for (const unidadeId of [unidadeInativa, semPatio]) {
      const parada = await credencial(m, unidadeId, "SUSPENDED");
      assert.deepEqual(recusa(await reativar(parada)), [400, "authority_unit_yard_required"]);
      assert.equal((await m.h.admin.authorityCredential.findUniqueOrThrow({ where: { id: parada } })).status, "SUSPENDED");
    }
    assert.deepEqual(recusa(await reativar(await credencial(m, semPatio, "REVOKED"))), [409, "revoked_is_terminal"]);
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
    assert.deepEqual([doConsole(unidadeDele), doConsole(unidadeInativa), doConsole(semPatio)], [{ name: "Pátio renomeado", active: true }, { name: "Pátio desativado", active: false }, null]);

    // Sem credencial ativa, o pátio desativa; já desativado, continua editável
    for (const id of [ativa, suspensa]) assert.equal((await chamar(m, "POST", `/authority-credentials/${id}/suspend`)).status, 200);
    assert.equal((await chamar(m, "PATCH", `/yards/${usado}`, { active: false })).status, 200);
    assert.equal(await ativo(usado), false);
    assert.equal((await chamar(m, "PATCH", `/yards/${m.inativo}`, { name: "Pátio desativado", active: false })).status, 200, "pátio já desativado, com credencial ativa, segue editável");
  });

  test("T-22 sem um único serviço de remoção o pedido entra sem serviço, e nunca se escolhe um por conta própria", async () => {
    const m = await mundo();
    const credencialId = await credencial(m, await unidade(m, m.p1));
    const { custody_profile_id } = await m.h.admin.serviceCatalog.findUniqueOrThrow({ where: { id: m.catalogo } });
    const semServico = async (nome: string) => {
      const [plate, antes] = [placa(), await contar(m)];
      assert.deepEqual(await pedir(m, credencialId, plate), RECEBIDO, nome);
      const [gravado] = await m.h.admin.$queryRaw<unknown[]>`
        SELECT status, service_catalog_id::text AS servico, work_order_id::text AS os FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND plate = ${plate}`;
      assert.deepEqual([gravado, await contar(m)], [{ status: "OPEN", servico: null, os: null }, antes], nome);
    };
    await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: false } });
    try {
      await semServico("nenhum serviço");
    } finally {
      await m.h.admin.serviceCatalog.update({ where: { id: m.catalogo }, data: { is_active: true } });
    }
    const segundo = await m.h.admin.serviceCatalog.create({ data: { tenant_id: m.org, name: "Outra remoção", custody_profile_id } });
    try {
      await semServico("dois serviços");
    } finally {
      await m.h.admin.serviceCatalog.delete({ where: { id: segundo.id } });
    }
  });

  test("T-23 encerrada a OS, a mesma placa abre outro pedido; em andamento, o pedido se junta", async () => {
    const m = await mundo();
    const credencialId = await credencial(m, await unidade(m, m.p1));
    const situacoes = async (plate: string) => (await chamados(m, plate)).map((chamado) => chamado.status).sort();
    const primeira = async (plate: string) => {
      assert.deepEqual(await pedir(m, credencialId, plate), RECEBIDO);
      return aceitar(m, plate);
    };

    for (const status of ["completed", "cancelled", "rejected"] as const) {
      const plate = placa();
      const os = await primeira(plate);
      await m.h.admin.workOrder.update({ where: { id: os }, data: { status, ...(status === "cancelled" ? { financial_cancellation_decision: "keep" } : {}) } });
      const antes = await contar(m);
      // Três pedidos juntos: um chamado novo, e os outros dois se somam a ele.
      const respostas = await Promise.all([1, 2, 3].map(() => pedir(m, credencialId, plate)));
      assert.deepEqual(respostas.map((r) => r.status), [200, 200, 200], status);
      assert.deepEqual([await situacoes(plate), await contar(m)], [["OPEN", "RECEIVED"], antes], status);
      const nova = await aceitar(m, plate);
      assert.ok(nova !== os, status);
    }

    // Pedido em triagem, ainda sem OS: o próximo se junta a ele, e nenhum dos dois é encerrado.
    const emTriagem = placa();
    await pedir(m, credencialId, emTriagem);
    assert.deepEqual(await pedir(m, credencialId, emTriagem), JUNTADO);
    assert.deepEqual(await situacoes(emTriagem), ["OPEN"]);

    // OS em andamento: continua sendo pedido repetido, em qualquer etapa.
    for (const status of ["open", "assigned", "on_site", "in_progress", "paused"]) {
      const plate = placa();
      const os = await primeira(plate);
      await m.h.admin.workOrder.update({ where: { id: os }, data: { status } });
      const antes = await contar(m);
      assert.deepEqual(await pedir(m, credencialId, plate), JUNTADO);
      assert.deepEqual([(await chamados(m, plate)).map((chamado) => [chamado.status, chamado.os]), await contar(m)], [[["RECEIVED", os]], antes], status);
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

    // Pedido primeiro: já escolheu o pátio e está gravando. A desativação espera, pela tela e por fora dela.
    const primeira = placa();
    let pedido: Promise<Resposta> | undefined;
    let pelaTela: Promise<Resposta> | undefined;
    let porFora: Promise<number> | undefined;
    await m.h.admin.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE authority_removal_requests IN SHARE ROW EXCLUSIVE MODE`;
      pedido = pedir(m, credencialId, primeira);
      await esperar("UPDATE authority_removal_requests r SET status", "o pedido, já com o pátio escolhido");
      pelaTela = chamar(m, "PATCH", `/yards/${daVez}`, { active: false });
      await esperar("FOR NO KEY UPDATE", "a desativação pela tela, esperando o pedido");
      porFora = desativar();
      await esperar("/* desativação */", "a desativação por fora, esperando o pedido");
    }, { timeout: 60_000 });
    assert.deepEqual(await pedido!, RECEBIDO);
    assert.equal((await chamados(m, primeira))[0]!.patio, daVez);
    assert.deepEqual(recusa(await pelaTela!), [409, "yard_serves_authority_units"]);
    assert.equal(await porFora!, 1);

    // Desativação primeiro, ainda sem confirmar: o pedido espera e entra sem pátio; nunca com um desativado.
    await m.h.admin.yard.update({ where: { id: daVez }, data: { active: true } });
    const segunda = placa();
    const antes = await contar(m);
    await m.h.admin.$transaction(async (tx) => {
      await tx.yard.update({ where: { id: daVez }, data: { active: false } });
      pedido = pedir(m, credencialId, segunda);
      await esperar("FOR SHARE OF y", "o pedido, conferindo o pátio");
    }, { timeout: 60_000 });
    assert.deepEqual(await pedido!, RECEBIDO);
    assert.deepEqual([await chamados(m, segunda), await contar(m)], [[{ status: "OPEN", os: null, patio: null }], antes]);
  });
}
