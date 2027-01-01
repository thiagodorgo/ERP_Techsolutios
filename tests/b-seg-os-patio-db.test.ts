import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, beforeEach } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// B-SEG-OS-PATIO (F1) — servidor real, login real, perfis e alcance lidos do Postgres sob papel sem superusuário e sem
// bypass de RLS. Duas organizações, três pátios (dois na mesma filial). Nenhum cabeçalho de papel, usuário ou permissão.
// Nada depende do seed: o que falta no catálogo nasce aqui.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-OS-PATIO exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Alcance = "empresa" | { patios?: readonly string[]; filiais?: readonly string[]; equipes?: readonly string[] } | "nenhum";
  type Pessoa = { readonly userId: string; readonly headers: Record<string, string> };
  type Mundo = {
    h: SessaoRealHarness;
    org: string;
    outraOrg: string;
    filial: string;
    p1: string;
    p2: string;
    p3: string;
    equipe: string;
    unidade1: string;
    unidade2: string;
    os: { p1: string; p2: string; p3: string; semUnidade: string; unidadeSemPatio: string; fora: string };
    todas: string[];
    despacho: { p1: string; p2: string; semPatio: string };
  };
  type Resposta = { status: number; body: any };

  let mundoPromise: Promise<Mundo> | undefined;
  let harness: SessaoRealHarness | undefined;
  const mundo = () => (mundoPromise ??= montar());
  beforeEach(async () => {
    // O operador do caixa também cadastra MFA (D-DONO-0101): cada pessoa nova usa três pedidos.
    // Os casos de alcance são independentes; não acumulam o balde HTTP dos casos anteriores.
    // O servidor novo mantém banco, sessões reais e todos os limites de produção.
    if (harness) await harness.religarServidor();
  });
  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function papelDoCatalogo(h: SessaoRealHarness, org: string, papel: string): Promise<string> {
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const existente = await h.admin.role.findFirst({ where: { tenant_id: org, key: papel } });
    if (existente) return existente.id;
    const role = await h.admin.role.create({ data: { tenant_id: org, key: papel, name: `Papel ${papel}`, scope: "tenant" } });
    for (const key of (ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    return role.id;
  }

  async function gravarAlcance(m: Pick<Mundo, "h" | "org">, userId: string, alcance: Alcance): Promise<void> {
    const base = { tenant_id: m.org, user_id: userId, created_by: userId, updated_by: userId };
    await m.h.admin.userAccessScope.deleteMany({ where: { tenant_id: m.org, user_id: userId } });
    if (alcance === "nenhum") return;
    if (alcance === "empresa") {
      await m.h.admin.userAccessScope.create({ data: { ...base, scope_type: "ORGANIZATION" } });
      return;
    }
    for (const yard_id of alcance.patios ?? []) await m.h.admin.userAccessScope.create({ data: { ...base, scope_type: "YARD", yard_id } });
    for (const branch_id of alcance.filiais ?? []) await m.h.admin.userAccessScope.create({ data: { ...base, scope_type: "BRANCH", branch_id } });
    for (const team_id of alcance.equipes ?? []) await m.h.admin.userAccessScope.create({ data: { ...base, scope_type: "TEAM", team_id } });
  }

  let sequencia = 0;
  async function pessoa(m: Pick<Mundo, "h" | "org">, papeis: readonly string[], alcance: Alcance): Promise<Pessoa> {
    const ids = [];
    for (const papel of papeis) ids.push(await papelDoCatalogo(m.h, m.org, papel));
    const novo = await novoUsuario(m.h, m.org, `os-patio-${++sequencia}`, papeis[0]!);
    for (const role_id of ids.slice(1)) await m.h.admin.userRoleAssignment.create({ data: { tenant_id: m.org, user_id: novo.userId, role_id } });
    await gravarAlcance(m, novo.userId, alcance);
    const sessao = await entrar(m.h, { tenantId: m.org, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  }

  async function novaOs(h: SessaoRealHarness, org: string, dados: { titulo: string; unidade?: string; tecnico?: string; equipe?: string }): Promise<string> {
    const os = await h.admin.workOrder.create({
      data: {
        tenant_id: org, code: `OSP-${randomUUID().slice(0, 8)}`, title: dados.titulo, authority_unit_id: dados.unidade ?? null,
        assigned_operator_id: dados.tecnico ?? null, team_id: dados.equipe ?? null,
      },
    });
    return os.id;
  }

  // A entrada tem limite por endereço: quem não muda de alcance nem recebe OS é a mesma pessoa em todos os testes.
  const fixas = new Map<string, Promise<Pessoa>>();
  function fixa(m: Mundo, papel: string, alcance: Alcance): Promise<Pessoa> {
    const chave = `${papel} ${JSON.stringify(alcance)}`;
    const quem = fixas.get(chave) ?? pessoa(m, [papel], alcance);
    fixas.set(chave, quem);
    return quem;
  }

  async function montar(): Promise<Mundo> {
    const h = (harness = await montarSessaoReal(connectionString!));
    const org = (await novaOrganizacao(h, "os-patio-1")).tenantId;
    const outraOrg = (await novaOrganizacao(h, "os-patio-2")).tenantId;
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const patio = async (tenant: string, filial: string, nome: string) =>
      (await h.admin.yard.create({ data: { tenant_id: tenant, branch_id: filial, name: nome, address: "Rua Sintética" } })).id;
    const unidade = async (tenant: string, nome: string, patioId: string | null) =>
      (await h.admin.authorityUnit.create({ data: { tenant_id: tenant, kind: "UOP", name: nome, default_yard_id: patioId } })).id;

    const filial = await insertFilialSql(h.admin, org, { name: "Filial 1" });
    const filial2 = await insertFilialSql(h.admin, org, { name: "Filial 2" });
    const filialFora = await insertFilialSql(h.admin, outraOrg, { name: "Filial fora" });
    const [p1, p2, p3] = [await patio(org, filial, "Pátio 1"), await patio(org, filial2, "Pátio 2"), await patio(org, filial, "Pátio 3")];
    const equipe = (await h.admin.team.create({ data: { tenant_id: org, name: "Equipe sintética" } })).id;
    const [unidade1, unidade2, unidade3] = [await unidade(org, "Unidade 1", p1), await unidade(org, "Unidade 2", p2), await unidade(org, "Unidade 3", p3)];
    const semPatio = await unidade(org, "Unidade sem pátio", null);
    const unidadeFora = await unidade(outraOrg, "Unidade fora", await patio(outraOrg, filialFora, "Pátio fora"));

    const os = {
      p1: await novaOs(h, org, { titulo: "Remoção do pátio um", unidade: unidade1 }),
      p2: await novaOs(h, org, { titulo: "Remoção exclusiva do dois", unidade: unidade2, equipe }),
      p3: await novaOs(h, org, { titulo: "Remoção do pátio três", unidade: unidade3 }),
      semUnidade: await novaOs(h, org, { titulo: "Remoção sem unidade" }),
      unidadeSemPatio: await novaOs(h, org, { titulo: "Remoção de unidade sem pátio", unidade: semPatio }),
      fora: await novaOs(h, outraOrg, { titulo: "Remoção de outra organização", unidade: unidadeFora }),
    };
    const alvo = await novoUsuario(h, org, "alvo", "field_technician");
    const despachar = async (work_order_id: string) =>
      (await h.admin.fieldDispatch.create({ data: { tenant_id: org, work_order_id, operator_user_id: alvo.userId, status: "assigned", metadata: {} } })).id;
    const despacho = { p1: await despachar(os.p1), p2: await despachar(os.p2), semPatio: await despachar(os.semUnidade) };
    // O papel do alvo nasceu sem permissão pelo helper; sai daqui para o catálogo montar o de verdade nos testes.
    await h.admin.userRoleAssignment.deleteMany({ where: { tenant_id: org, user_id: alvo.userId } });
    await h.admin.role.deleteMany({ where: { tenant_id: org, key: "field_technician" } });
    return { h, org, outraOrg, filial, p1, p2, p3, equipe, unidade1, unidade2, os, todas: [os.p1, os.p2, os.p3, os.semUnidade, os.unidadeSemPatio], despacho };
  }

  const chamar = async (m: Mundo, quem: Pessoa, caminho: string, method = "GET"): Promise<Resposta> => {
    const r = await requestJson(m.h.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers });
    return { status: r.status, body: r.body };
  };
  const itens = (r: Resposta): Array<{ id: string }> => (Array.isArray(r.body.data) ? r.body.data : (r.body.data?.items ?? r.body.items));
  const totalDe = (r: Resposta): number => r.body.pagination?.total ?? r.body.meta?.total ?? r.body.data?.total ?? r.body.total;
  const cursorDe = (r: Resposta): string | null => r.body.pagination?.nextCursor ?? r.body.meta?.nextCursor ?? r.body.data?.nextCursor ?? r.body.nextCursor ?? null;
  async function lista(m: Mundo, quem: Pessoa, consulta = "", rota = "/work-orders"): Promise<{ ids: string[]; total: number }> {
    const r = await chamar(m, quem, `${rota}?limit=100${consulta}`);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    return { ids: itens(r).map((item) => item.id).sort(), total: totalDe(r) };
  }
  const conjunto = (...ids: string[]) => ({ ids: [...ids].sort(), total: ids.length });
  async function caminhada(m: Mundo, quem: Pessoa, extra = ""): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let pagina = 0; pagina < 20; pagina += 1) {
      const r: Resposta = await chamar(m, quem, `/work-orders?limit=1&paginate=cursor${extra}${cursor ? `&cursor=${cursor}` : ""}`);
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
      ids.push(...itens(r).map((item) => item.id));
      cursor = cursorDe(r);
      if (!cursor) return ids.sort();
    }
    throw new Error("a caminhada por cursor não terminou");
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

  test("T-01 lista de OS só dos pátios da pessoa, com total, busca e cursor", async () => {
    const m = await mundo();
    const doP1 = await fixa(m, "operator", { patios: [m.p1] });
    const dosDois = await fixa(m, "operator", { patios: [m.p1, m.p2] });
    const daFilial = await pessoa(m, ["manager"], { filiais: [m.filial] });
    const daEmpresa = await fixa(m, "operator", "empresa");

    assert.deepEqual(await lista(m, doP1), conjunto(m.os.p1));
    assert.deepEqual(await lista(m, dosDois), conjunto(m.os.p1, m.os.p2));
    assert.deepEqual(await lista(m, daFilial), conjunto(m.os.p1, m.os.p3), "a filial vale pelos pátios dela");
    assert.deepEqual(await lista(m, daEmpresa), conjunto(...m.todas));

    assert.deepEqual(await lista(m, doP1, "&search=exclusiva"), conjunto(), "a busca não acha a OS de outro pátio");
    assert.deepEqual(await lista(m, doP1, "&search=Remo%C3%A7%C3%A3o"), conjunto(m.os.p1), "a busca intersecta com o pátio");
    assert.deepEqual(await lista(m, daEmpresa, "&search=exclusiva"), conjunto(m.os.p2));

    const alem = await chamar(m, doP1, "/work-orders?limit=10&offset=5");
    assert.deepEqual([itens(alem).length, totalDe(alem)], [0, 1]);
    assert.deepEqual(await caminhada(m, dosDois), conjunto(m.os.p1, m.os.p2).ids);
    assert.deepEqual(await caminhada(m, daEmpresa), conjunto(...m.todas).ids);

    // O pedido não escolhe pátio: parâmetro inventado não alarga.
    assert.deepEqual(await lista(m, doP1, `&yardId=${m.p2}&yardIds=${m.p2}&workOrderIds=${m.os.p2}`), conjunto(m.os.p1));
  });

  test("T-02 OS de outro pátio responde como inexistente em todas as leituras", async () => {
    const m = await mundo();
    const doP1 = await pessoa(m, ["manager"], { patios: [m.p1] });
    const daEmpresa = await fixa(m, "manager", "empresa");
    const outro = randomUUID();
    // `medeOk`: a mesma rota responde 200 para quem vê a empresa inteira e para o pátio certo, então o 404 é do recorte.
    const leituras: ReadonlyArray<readonly [string, boolean]> = [
      ["", true], ["/map-start-points", true], ["/timeline", true], ["/attachments", true], ["/evidences", true], ["/comments", true],
      ["/audit-logs", true], ["/route", false],
      [`/attachments/${outro}/download`, false], [`/evidences/${outro}/download`, false],
    ];
    const erros: string[] = [];
    for (const [sufixo, medeOk] of leituras) {
      const inexistente = await chamar(m, doP1, `/work-orders/${randomUUID()}${sufixo}`);
      if (inexistente.status !== 404) erros.push(`inexistente ${sufixo}: ${inexistente.status}`);
      for (const [nome, id] of [["outro pátio", m.os.p2], ["sem unidade", m.os.semUnidade], ["outra organização", m.os.fora]] as const) {
        const r = await chamar(m, doP1, `/work-orders/${id}${sufixo}`);
        if (JSON.stringify(r) !== JSON.stringify(inexistente)) erros.push(`${nome} ${sufixo}: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      }
      if (!medeOk) continue;
      for (const [quem, id] of [[doP1, m.os.p1], [daEmpresa, m.os.p2]] as const) {
        const r = await chamar(m, quem, `/work-orders/${id}${sufixo}`);
        if (r.status !== 200) erros.push(`devia abrir ${sufixo}: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      }
    }
    // Valores da OS: a trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) recusa quem é de um pátio antes de ler a OS, com a mesma
    // resposta para a dele, a de outro pátio, a de outra organização e a inexistente. A empresa inteira segue abrindo.
    const valores = await chamar(m, doP1, `/work-orders/${randomUUID()}/financial-items`);
    assert.deepEqual([valores.status, valores.body.error?.reason], [403, "area_needs_whole_company"]);
    for (const id of [m.os.p1, m.os.p2, m.os.semUnidade, m.os.fora]) {
      assert.deepEqual(await chamar(m, doP1, `/work-orders/${id}/financial-items`), valores, id);
    }
    const inexistente = await chamar(m, daEmpresa, `/work-orders/${randomUUID()}/financial-items`);
    assert.equal(inexistente.status, 404);
    assert.deepEqual(await chamar(m, daEmpresa, `/work-orders/${m.os.fora}/financial-items`), inexistente);
    assert.equal((await chamar(m, daEmpresa, `/work-orders/${m.os.p2}/financial-items`)).status, 200);
    assert.deepEqual(erros, []);
  });

  test("T-03 OS sem pátio só para a empresa inteira e o técnico dela", async () => {
    const m = await mundo();
    const doP1 = await pessoa(m, ["operator"], { patios: [m.p1, m.p2, m.p3] });
    const daEquipe = await pessoa(m, ["operator"], { equipes: [m.equipe] });
    const daEmpresa = await fixa(m, "operator", "empresa");
    const responsavel = await pessoa(m, ["operator"], { patios: [m.p1] });
    const dele = await novaOs(m.h, m.org, { titulo: "Remoção particular dele", tecnico: responsavel.userId });
    try {
      for (const id of [m.os.semUnidade, m.os.unidadeSemPatio, dele]) {
        assert.equal((await chamar(m, doP1, `/work-orders/${id}`)).status, 404);
        assert.equal((await chamar(m, daEmpresa, `/work-orders/${id}`)).status, 200);
      }
      assert.deepEqual(await lista(m, doP1), conjunto(m.os.p1, m.os.p2, m.os.p3));
      assert.deepEqual(await lista(m, daEquipe), conjunto(), "equipe em comum não abre a OS");
      assert.equal((await chamar(m, responsavel, `/work-orders/${dele}`)).status, 200);
      assert.deepEqual(await lista(m, responsavel), conjunto(m.os.p1, dele));
    } finally {
      await m.h.admin.workOrder.delete({ where: { id: dele } });
    }
  });

  test("T-04 técnico de campo vê as mesmas OS de antes", async () => {
    const m = await mundo();
    const comP1 = await pessoa(m, ["field_technician"], { patios: [m.p1] });
    const semAlcance = await pessoa(m, ["field_technician"], "nenhum");
    const misto = await pessoa(m, ["operator", "field_technician"], { patios: [m.p1] });
    const criadas: string[] = [];
    const nova = async (tecnico: string, unidade?: string) => {
      const id = await novaOs(m.h, m.org, { titulo: "OS do técnico", tecnico, unidade });
      criadas.push(id);
      return id;
    };
    try {
      for (const tecnico of [comP1, semAlcance]) {
        const perfil = await m.h.admin.operatorProfile.create({ data: { tenant_id: m.org, user_id: tecnico.userId } });
        const dele = [await nova(tecnico.userId, m.unidade2), await nova(perfil.id, m.unidade2), await nova(tecnico.userId)];
        assert.deepEqual(await lista(m, tecnico), conjunto(...dele));
        assert.deepEqual(await caminhada(m, tecnico, "&scope=assigned"), conjunto(...dele).ids, "o pedido do app");
        for (const id of dele) assert.equal((await chamar(m, tecnico, `/work-orders/${id}`)).status, 200);
        assert.equal((await chamar(m, tecnico, `/work-orders/${m.os.p1}`)).status, 404, "a do pátio que não é dele segue fora");
      }
      const perfilMisto = await m.h.admin.operatorProfile.create({ data: { tenant_id: m.org, user_id: misto.userId } });
      const dele = [await nova(misto.userId, m.unidade2), await nova(perfilMisto.id, m.unidade2)];
      assert.deepEqual(await lista(m, misto), conjunto(m.os.p1, ...dele), "as do pátio e as dele");
      for (const id of [m.os.p1, ...dele]) assert.equal((await chamar(m, misto, `/work-orders/${id}`)).status, 200);
      assert.deepEqual(await lista(m, misto, "&scope=assigned"), conjunto(...dele));
    } finally {
      await m.h.admin.workOrder.deleteMany({ where: { id: { in: criadas } } });
    }
  });

  test("T-05 despachos seguem o pátio da OS", async () => {
    const m = await mundo();
    const rota = "/operations/dispatches";
    const doP1 = await fixa(m, "operator", { patios: [m.p1] });
    const dosDois = await fixa(m, "operator", { patios: [m.p1, m.p2] });
    const daEmpresa = await fixa(m, "operator", "empresa");
    assert.deepEqual(await lista(m, doP1, "", rota), conjunto(m.despacho.p1));
    assert.deepEqual(await lista(m, dosDois, "", rota), conjunto(m.despacho.p1, m.despacho.p2));
    assert.deepEqual(await lista(m, daEmpresa, "", rota), conjunto(m.despacho.p1, m.despacho.p2, m.despacho.semPatio));
    assert.deepEqual(await lista(m, doP1, `&workOrderId=${m.os.p2}`, rota), conjunto());
    for (const sufixo of ["", "/timeline"]) {
      const inexistente = await chamar(m, doP1, `${rota}/${randomUUID()}${sufixo}`);
      assert.equal(inexistente.status, 404);
      for (const id of [m.despacho.p2, m.despacho.semPatio]) assert.deepEqual(await chamar(m, doP1, `${rota}/${id}${sufixo}`), inexistente);
      assert.equal((await chamar(m, doP1, `${rota}/${m.despacho.p1}${sufixo}`)).status, 200);
      assert.equal((await chamar(m, daEmpresa, `${rota}/${m.despacho.p2}${sufixo}`)).status, 200);
    }
  });

  // Lê o stream evento a evento, sem espera fixa: quem chama publica uma sentinela por último e lê até ela.
  async function abrirStream(m: Mundo, quem: Pessoa) {
    const controle = new AbortController();
    const resposta = await fetch(`${m.h.baseUrl}/api/v1/operations/field-events/stream`, { headers: quem.headers, signal: controle.signal });
    assert.equal(resposta.status, 200);
    const leitor = resposta.body!.getReader();
    const texto = new TextDecoder();
    let sobra = "";
    const proximo = async (): Promise<{ nome: string; dados: any }> => {
      for (;;) {
        const fim = sobra.indexOf("\n\n");
        if (fim >= 0) {
          const bloco = sobra.slice(0, fim);
          sobra = sobra.slice(fim + 2);
          const nome = /^event: (.*)$/m.exec(bloco)?.[1];
          if (nome) return { nome, dados: JSON.parse(/^data: (.*)$/m.exec(bloco)![1]!) };
          continue;
        }
        const { done, value } = await leitor.read();
        assert.ok(!done, "o stream fechou antes da sentinela");
        sobra += texto.decode(value, { stream: true });
      }
    };
    assert.equal((await proximo()).nome, "ready");
    return {
      async ate(sentinela: string): Promise<string[]> {
        const recebidos: string[] = [];
        for (;;) {
          const { dados } = await proximo();
          recebidos.push(dados.id);
          if (dados.id === sentinela) return recebidos;
        }
      },
      fechar: () => controle.abort(),
    };
  }

  test("T-06 tempo real entrega só evento do pátio da pessoa", { timeout: 120_000 }, async () => {
    const m = await mundo();
    const { fieldOpsRealtimeBroker } = await import("../src/modules/field-ops-realtime/field-ops-realtime.broker.js");
    const doP1 = await pessoa(m, ["operator"], { patios: [m.p1] }); // muda de alcance no meio
    const daEmpresa = await fixa(m, "operator", "empresa");
    const [streamP1, streamEmpresa] = [await abrirStream(m, doP1), await abrirStream(m, daEmpresa)];
    const publicar = (rotulo: string, name: string, payload: Record<string, unknown>): string => {
      const id = `${rotulo}-${randomUUID()}`;
      assert.equal(fieldOpsRealtimeBroker.publish({ id, name, tenantId: m.org, occurredAt: new Date().toISOString(), payload } as never), true);
      return id;
    };
    try {
      const enviados = [
        publicar("os-p2", "work_order.status_changed", { entity_type: "work_order", entity_id: m.os.p2, to_status: "assigned" }),
        publicar("despacho-p2", "field_dispatch.created", { entity_type: "field_dispatch", entity_id: m.despacho.p2, work_order_id: m.os.p2 }),
        publicar("sem-os", "field_dispatch.created", { entity_type: "field_dispatch", entity_id: randomUUID() }),
        publicar("os-p1", "work_order.status_changed", { entity_type: "work_order", entity_id: m.os.p1, to_status: "assigned" }),
        publicar("posicao", "field_location.updated", { entity_type: "field_operator_location", operator_user_id: doP1.userId }),
        publicar("despacho-p1", "field_dispatch.status_changed", { entity_type: "field_dispatch", entity_id: m.despacho.p1, work_order_id: m.os.p1, operator_user_id: doP1.userId }),
      ];
      const ultimo = enviados.at(-1)!;
      assert.deepEqual(await streamP1.ate(ultimo), enviados.slice(3), "só o pátio 1 e a posição, na ordem");
      assert.deepEqual(await streamEmpresa.ate(ultimo), enviados, "a empresa inteira recebe tudo, na ordem");

      // Perder o pátio vale no evento seguinte, sem reconectar.
      await gravarAlcance(m, doP1.userId, { patios: [m.p2] });
      publicar("os-p1-depois", "work_order.status_changed", { entity_type: "work_order", entity_id: m.os.p1 });
      const agora = publicar("os-p2-depois", "work_order.status_changed", { entity_type: "work_order", entity_id: m.os.p2 });
      assert.deepEqual(await streamP1.ate(agora), [agora]);
    } finally {
      streamP1.fechar();
      streamEmpresa.fechar();
    }
  });

  test("T-09 aviso gravado de OS que mudou de pátio não mostra dado da OS, e abrir responde não encontrada", async () => {
    const m = await mundo();
    const doP1 = await fixa(m, "operator", { patios: [m.p1] });
    const os = await novaOs(m.h, m.org, { titulo: "OS que muda de pátio", unidade: m.unidade1 });
    try {
      const gravar = (type: string, extra: Record<string, unknown>) =>
        m.h.admin.notification.create({
          data: { tenant_id: m.org, recipient_user_id: doP1.userId, type, title: "Aviso", message: "Texto com o código da OS", metadata: { workOrderId: os }, ...extra } as never,
        });
      const daOs = await gravar("work_order.unable_to_start", { source_type: "work_order", source_id: os, action_url: `/work-orders/${os}` });
      const doDespacho = await gravar("field_dispatch.checklist_run_failed", { source_type: "field_dispatch", source_id: m.despacho.p1, action_url: `/operations/dispatches/${m.despacho.p1}` });
      const alheio = await gravar("inventory.reorder_point", { source_type: "inventory_item", source_id: "item", metadata: {} });
      const ler = async () => new Map(((await chamar(m, doP1, "/notifications")).body.data as any[]).map((item) => [item.id, item]));

      const antes = await ler();
      for (const aviso of [daOs, doDespacho, alheio]) assert.equal(antes.get(aviso.id).message, "Texto com o código da OS");
      assert.equal(antes.get(daOs.id).actionUrl, `/work-orders/${os}`);

      await m.h.admin.workOrder.update({ where: { id: os }, data: { authority_unit_id: m.unidade2 } });
      const depois = await ler();
      assert.equal(depois.size, 3, "nenhum aviso some da lista");
      const marcado = (await chamar(m, doP1, `/notifications/${daOs.id}/read`, "POST")).body.data;
      for (const aviso of [depois.get(daOs.id), depois.get(doDespacho.id), marcado]) {
        assert.deepEqual([aviso.sourceId, aviso.actionUrl, aviso.metadata], [null, null, {}]);
        assert.doesNotMatch(JSON.stringify(aviso), new RegExp(`${os}|código da OS`));
      }
      assert.deepEqual(depois.get(alheio.id), antes.get(alheio.id));
      assert.deepEqual(await chamar(m, doP1, `/work-orders/${os}`), await chamar(m, doP1, `/work-orders/${randomUUID()}`));
    } finally {
      await m.h.admin.workOrder.delete({ where: { id: os } });
    }
  });

  test("T-10 empresa inteira e administrador, com ou sem alcance gravado, seguem vendo tudo", async () => {
    const m = await mundo();
    const administrador = await pessoa(m, ["tenant_admin"], "nenhum");
    const gestor = await pessoa(m, ["manager"], "nenhum");
    // A filial antiga do cadastro não é acesso gravado: restringe o gestor, não o administrador.
    const filialAntiga = (quem: Pessoa, branch_id: string | null) => m.h.admin.user.update({ where: { id: quem.userId }, data: { branch_id } });
    const veemTudo = [
      ["administrador sem alcance", administrador, async () => undefined],
      ["administrador só com a filial antiga do cadastro", administrador, () => filialAntiga(administrador, m.filial)],
      ["administrador com a empresa inteira", administrador, () => gravarAlcance(m, administrador.userId, "empresa")],
      ["gestor com a empresa inteira", await fixa(m, "manager", "empresa"), async () => undefined],
      ["auditor com a empresa inteira", await fixa(m, "auditor", "empresa"), async () => undefined],
    ] as const;
    for (const [nome, quem, preparar] of veemTudo) {
      await preparar();
      assert.deepEqual(await lista(m, quem), conjunto(...m.todas), nome);
      assert.deepEqual(await lista(m, quem, "", "/operations/dispatches"), conjunto(...Object.values(m.despacho)), nome);
      for (const id of m.todas) assert.equal((await chamar(m, quem, `/work-orders/${id}`)).status, 200, nome);
      assert.equal((await chamar(m, quem, `/work-orders/${m.os.fora}`)).status, 404, `${nome}: outra organização`);
    }
    assert.deepEqual(await lista(m, gestor), conjunto(), "sem acesso gravado, lista vazia");
    assert.deepEqual(await lista(m, gestor, "", "/operations/dispatches"), conjunto());
    assert.equal((await chamar(m, gestor, `/work-orders/${m.os.p1}`)).status, 404);
    await filialAntiga(gestor, m.filial);
    assert.deepEqual(await lista(m, gestor), conjunto(m.os.p1, m.os.p3), "a filial antiga vale pelos pátios dela");
    await gravarAlcance(m, administrador.userId, { patios: [m.p1] });
    assert.deepEqual(await lista(m, administrador), conjunto(m.os.p1), "administrador com pátio gravado segue o gravado");
  });
}
