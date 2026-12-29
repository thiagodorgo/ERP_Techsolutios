import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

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
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-GRV-TELA-OPERACAO-PATIO (F1) — servidor real, login real, perfis e negações lidos do Postgres sob papel sem superusuário
// e sem bypass de RLS. Duas organizações e dois pátios. Nada depende do seed: o que falta no catálogo nasce aqui.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-TOP-03 exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  // Antes de carregar qualquer módulo que leia `config/env` (o job `backend` exporta `memory`): por isso o
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  const PATIO = [
    "legacy_yard_operator",
    "legacy_release_operator",
    "legacy_yard_supervisor",
    "legacy_unit_manager",
    "legacy_unit_authority_manager",
  ] as const;
  const GESTORES = ["legacy_unit_manager", "legacy_unit_authority_manager"] as const;

  type Local = { filial: string; conta: string; grupo: string; patio: string; area: string; vaga: string; perfil: string; processo: string; notificacao: string; tabela: string; tarifa: string };
  type Pessoa = { readonly userId: string; readonly headers: Record<string, string>; readonly permissoes: ReadonlySet<string> };
  type Mundo = { h: SessaoRealHarness; org: string; outraOrg: string; a: Local; b: Local; fora: Local; pessoas: Map<string, Pessoa>; releaseVersion: string };

  let mundoPromise: Promise<Mundo> | undefined;
  let harness: SessaoRealHarness | undefined;
  const mundo = () => (mundoPromise ??= montar());

  after(async () => {
    await mundoPromise?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function permissoesDosPapeis(papeis: readonly string[]): Promise<Set<string>> {
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    return new Set(papeis.flatMap((papel) => [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!]));
  }

  async function papelDoCatalogo(h: SessaoRealHarness, org: string, papel: string): Promise<string> {
    const existente = await h.admin.role.findFirst({ where: { tenant_id: org, key: papel } });
    const role = existente ?? (await h.admin.role.create({ data: { tenant_id: org, key: papel, name: `Papel ${papel}`, scope: "tenant" } }));
    for (const key of await permissoesDosPapeis([papel])) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    return role.id;
  }

  // A pessoa nasce com os papéis e só com o alcance do pátio A (e da filial dele, que os gestores precisam para criar pátio).
  // Com `empresaInteira`, o alcance é o da organização: tarifas e títulos ainda não separam por pátio, e a trava por área
  // (B-DEPLOY-ACESSOS-INICIAIS F6) recusa antes quem é restrito; o que estes casos medem é a tela e a permissão.
  async function pessoa(m: { h: SessaoRealHarness; org: string; a: Local }, tag: string, papeis: readonly string[], empresaInteira = false): Promise<Pessoa> {
    const { h, org, a } = m;
    const ids = [];
    for (const papel of papeis) ids.push(await papelDoCatalogo(h, org, papel));
    const novo = await novoUsuario(h, org, tag, papeis[0]!);
    for (const role_id of ids.slice(1)) await h.admin.userRoleAssignment.create({ data: { tenant_id: org, user_id: novo.userId, role_id } });
    const autoria = { created_by: novo.userId, updated_by: novo.userId };
    if (empresaInteira) {
      await h.admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, scope_type: "ORGANIZATION", ...autoria } });
    } else {
      await h.admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, scope_type: "YARD", yard_id: a.patio, ...autoria } });
      await h.admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, scope_type: "BRANCH", branch_id: a.filial, ...autoria } });
    }
    const sessao = await entrar(h, { tenantId: org, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken), permissoes: await permissoesDosPapeis(papeis) };
  }

  async function novoProcesso(h: SessaoRealHarness, org: string, local: Pick<Local, "patio" | "perfil">): Promise<string> {
    const processo = await h.admin.impoundProcess.create({
      data: {
        tenant_id: org, profile_id: local.perfil, yard_id: local.patio, origin_authority: "Autoridade sintética",
        vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`, status: "ACTIVE_CUSTODY",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [], entered_at: new Date(Date.now() - 3_600_000), custody_seq_head: 1, custody_hash_head: "a".repeat(64),
      },
    });
    await h.admin.custodyEvent.create({
      data: { tenant_id: org, process_id: processo.id, seq: 1, type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL" }, occurred_at: new Date(), prev_hash: "b".repeat(64), hash: "a".repeat(64) },
    });
    return processo.id;
  }

  async function novaNotificacao(h: SessaoRealHarness, org: string, processo: string): Promise<string> {
    const linha = await h.admin.processNotification.create({
      data: { tenant_id: org, process_id: processo, kind: "OWNER_INITIAL", status: "DUE", due_at: new Date(Date.now() - 86_400_000) },
    });
    return linha.id;
  }

  async function novoLocal(h: SessaoRealHarness, org: string, letra: string): Promise<Local> {
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const filial = await insertFilialSql(h.admin, org, { name: `Filial ${letra}` });
    // A diária do perfil tem serviço e tarifa vigentes: abrir a liberação fecha o livro do processo.
    const diaria = await h.admin.serviceCatalog.create({ data: { tenant_id: org, name: `Diária ${letra}` } });
    const grupo = await h.admin.yardGroup.create({ data: { tenant_id: org, name: `Grupo ${letra}` } });
    const conta = await h.admin.financialAccount.create({ data: { tenant_id: org, name: `Caixa ${letra}` } });
    const patio = await h.admin.yard.create({ data: { tenant_id: org, branch_id: filial, yard_group_id: grupo.id, name: `Pátio ${letra}`, address: `Rua ${letra}`, financial_account_id: conta.id } });
    const area = await h.admin.yardArea.create({ data: { tenant_id: org, yard_id: patio.id, kind: "BLOCK", name: `Área ${letra}` } });
    const vaga = await h.admin.yardSpot.create({ data: { tenant_id: org, area_id: area.id, code: `V-${letra}` } });
    const perfil = await h.admin.jurisdictionProfile.create({
      data: {
        tenant_id: org, name: `Perfil ${letra}`, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60,
        auction_edict_business_days: 15, daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [], daily_service_catalog_id: diaria.id,
      },
    });
    const processo = await novoProcesso(h, org, { patio: patio.id, perfil: perfil.id });
    const tabela = await h.admin.priceTable.create({ data: { tenant_id: org, branch_id: filial, name: `Tabela ${letra}`, currency: "BRL", status: "published", is_active: true } });
    const tarifa = await h.admin.tariff.create({ data: { tenant_id: org, price_table_id: tabela.id, service_catalog_id: diaria.id, billing_mode: "DAILY", unit_price: 100, currency: "BRL", origin: "manual", name: `Diária ${letra}`, status: "active", is_active: true } });
    return { filial, conta: conta.id, grupo: grupo.id, patio: patio.id, area: area.id, vaga: vaga.id, perfil: perfil.id, processo, notificacao: await novaNotificacao(h, org, processo), tabela: tabela.id, tarifa: tarifa.id };
  }

  async function montar(): Promise<Mundo> {
    const h = (harness = await montarSessaoReal(connectionString!));
    const org = (await novaOrganizacao(h, "tela-op-1")).tenantId;
    const outraOrg = (await novaOrganizacao(h, "tela-op-2")).tenantId;
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const base = { h, org, outraOrg, a: await novoLocal(h, org, "A"), b: await novoLocal(h, org, "B"), fora: await novoLocal(h, outraOrg, "C") };
    const pessoas = new Map<string, Pessoa>();
    for (const papel of PATIO) pessoas.set(papel, await pessoa(base, papel.replace("legacy_", "").replaceAll("_", "-"), [papel]));
    // A matriz consulta processos sem liberação. A versão bem formada vem de uma abertura real separada,
    // para chegar ao recorte/404 sem fabricar um token nem alterar os processos observados na matriz.
    const fixtureProcesso = await novoProcesso(h, org, base.a);
    const fixture = await requestJson(h.baseUrl, `/api/v1/impound-processes/${fixtureProcesso}/release/start`, {
      method: "POST", headers: { ...pessoas.get("legacy_unit_manager")!.headers, "x-screen-path": "/patios/liberacoes" }, body: recipientForStart,
    });
    const releaseVersion = (fixture.body.data as { version?: unknown } | undefined)?.version;
    if (fixture.status !== 201 || typeof releaseVersion !== "string") throw new Error(`Falha abrindo liberação da fixture: ${fixture.status}`);
    return { ...base, pessoas, releaseVersion };
  }

  type Resposta = { status: number; reason?: string; texto: string };
  async function chamar(m: Mundo, quem: Pessoa, metodo: string, caminho: string, corpo?: unknown, pagina?: string): Promise<Resposta> {
    if (metodo === "POST" && /^\/impound-processes\/[^/]+\/release\/(?:recipient|transport|consume)$/.test(caminho)) {
      corpo = { ...(corpo as Record<string, unknown>), expected_version: m.releaseVersion };
    }
    const resposta = await requestJson(m.h.baseUrl, `/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, ...(pagina ? { "x-screen-path": pagina } : {}) },
      ...(corpo === undefined ? {} : { body: corpo }),
    });
    return { status: resposta.status, reason: resposta.body?.error?.reason, texto: JSON.stringify(resposta.body).slice(0, 300) };
  }

  const dossie = (local: Local) => `/patios/processos/${local.processo}`;
  type Operacao = {
    nome: string;
    metodo: string;
    permissoes: readonly string[];
    pagina: (local: Local) => string;
    caminho: (local: Local) => string;
    corpo?: (local: Local) => unknown;
    recursoProprio?: "processo" | "notificacao";
    sucesso?: number;
  };
  const p = "/impound-processes";
  // As 17 operações abertas pela F1 que têm pátio, processo ou filial (o acervo não tem; tarifas seguem fechadas).
  const OPERACOES: readonly Operacao[] = [
    { nome: "liberação: abrir", metodo: "POST", permissoes: ["impound:transition"], pagina: () => "/patios/liberacoes", caminho: (l) => `${p}/${l.processo}/release/start`, corpo: () => recipientForStart, recursoProprio: "processo", sucesso: 201 },
    { nome: "liberação: quem retira", metodo: "POST", permissoes: ["release:process"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/release/recipient`, corpo: () => ({ recipient_name: "Pessoa Sintética" }) },
    { nome: "liberação: requisito", metodo: "POST", permissoes: ["release:process"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/release/checks`, corpo: () => ({ code: "DEBTS_SETTLED", satisfied: true }) },
    { nome: "liberação: concluir", metodo: "POST", permissoes: ["impound:transition"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/release/consume`, corpo: () => ({}) },
    { nome: "reparo: abrir", metodo: "POST", permissoes: ["impound:transition"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/release/for-repair/start`, corpo: () => ({ repair_deadline: new Date(Date.now() + 10 * 86_400_000).toISOString() }) },
    { nome: "reparo: devolver", metodo: "POST", permissoes: ["impound:transition"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/release/for-repair/return`, corpo: () => ({}) },
    { nome: "quitar", metodo: "POST", permissoes: ["screen:impound_settlement", "charging:settle"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/charges/settle`, corpo: () => ({ account_id: randomUUID(), payment_method: "cash", amount: "10.00", client_action_id: randomUUID() }) },
    { nome: "saída judicial", metodo: "POST", permissoes: ["impound:transition", "release:process"], pagina: dossie, caminho: (l) => `${p}/${l.processo}/judicial-exit`, corpo: () => ({}) },
    { nome: "emitir notificação", metodo: "POST", permissoes: ["impound:notify"], pagina: () => "/patios/notificacoes", caminho: (l) => `${p}/${l.processo}/notifications/${l.notificacao}/issue`, corpo: () => ({ channel: "POSTAL" }), recursoProprio: "notificacao" },
    { nome: "dispensar notificação", metodo: "POST", permissoes: ["impound:notify"], pagina: () => "/patios/notificacoes", caminho: (l) => `${p}/${l.processo}/notifications/${l.notificacao}/waive`, corpo: () => ({ reason: "Motivo sintético" }), recursoProprio: "notificacao", sucesso: 200 },
    { nome: "prévia da entrada", metodo: "GET", permissoes: ["impound:read", "charging:read"], pagina: () => "/patios/processos", caminho: (l) => `${p}/entry-charge-preview?profile_id=${l.perfil}&yard_id=${l.patio}`, sucesso: 200 },
    { nome: "criar pátio", metodo: "POST", permissoes: ["yard:create"], pagina: () => "/patios/patios", caminho: () => "/yards", corpo: (l) => ({ name: `Pátio novo ${randomUUID().slice(0, 6)}`, address: "Rua Nova", branch_id: l.filial, yard_group_id: l.grupo, financial_account_id: l.conta, confirm_shared_account: true, city_ibge_code: "3550308", zip_code: "01001000", timezone: "America/Sao_Paulo" }), sucesso: 201 },
    { nome: "editar pátio", metodo: "PATCH", permissoes: ["yard:update"], pagina: () => "/patios/patios", caminho: (l) => `/yards/${l.patio}`, corpo: () => ({ capacity_hint: 40 }), sucesso: 200 },
    { nome: "criar área", metodo: "POST", permissoes: ["yard:create"], pagina: (l) => `/patios/patios/${l.patio}`, caminho: (l) => `/yards/${l.patio}/areas`, corpo: () => ({ kind: "BLOCK", name: `Área ${randomUUID().slice(0, 6)}` }), sucesso: 201 },
    { nome: "editar área", metodo: "PATCH", permissoes: ["yard:update"], pagina: (l) => `/patios/patios/${l.patio}`, caminho: (l) => `/yard-areas/${l.area}`, corpo: () => ({ covered: true }), sucesso: 200 },
    { nome: "criar vaga", metodo: "POST", permissoes: ["yard:create"], pagina: (l) => `/patios/patios/${l.patio}`, caminho: (l) => `/yard-areas/${l.area}/spots`, corpo: () => ({ code: `V${randomUUID().slice(0, 5)}`, vehicle_class: "ANY" }), sucesso: 201 },
    { nome: "editar vaga", metodo: "PATCH", permissoes: ["yard:update"], pagina: (l) => `/patios/patios/${l.patio}`, caminho: (l) => `/yard-spots/${l.vaga}`, corpo: () => ({ covered: true }), sucesso: 200 },
  ];

  const TABELAS = ["impound_processes", "impound_releases", "release_requirement_checks", "process_notifications", "process_notification_dispatches", "process_charges", "impound_manual_settlements", "process_exits", "custody_events", "yards", "yard_areas", "yard_spots", "price_tables", "tariffs"];
  async function foto(m: Mundo): Promise<Record<string, string>> {
    const saida: Record<string, string> = {};
    for (const tabela of TABELAS) {
      const [linha] = await m.h.admin.$queryRawUnsafe<Array<{ n: string }>>(
        `SELECT count(*)::text || ':' || coalesce(md5(string_agg(to_jsonb(t)::text, '|' ORDER BY t.id)), '') AS n FROM "${tabela}" t WHERE tenant_id = ANY($1::uuid[])`,
        [m.org, m.outraOrg],
      );
      saida[tabela] = linha!.n;
    }
    return saida;
  }

  test("T-TOP-03 postura: papel sem superusuário e sem bypass de RLS, permissões lidas do banco", async () => {
    const m = await mundo();
    const { env } = await import("../src/config/env.js");
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "os serviços do app leem o banco, não a memória");
    assert.deepEqual(
      await m.h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      [{ rolsuper: false, rolbypassrls: false }],
    );
    for (const papel of PATIO) {
      const eu = await requestJson(m.h.baseUrl, "/api/v1/me", { headers: m.pessoas.get(papel)!.headers });
      assert.deepEqual([...(eu.body.data as { permissions: string[] }).permissions].sort(), [...m.pessoas.get(papel)!.permissoes].sort(), papel);
    }
  });

  for (const papel of PATIO) {
    test(`T-TOP-03 ${papel} abre a liberação a partir de /patios/liberacoes, a tela que já lista a operação`, async () => {
      const m = await mundo();
      const quem = m.pessoas.get(papel)!;
      assert.ok(quem.permissoes.has("screen:patios.releases") && quem.permissoes.has("impound:transition"));
      const processo = await novoProcesso(m.h, m.org, m.a);
      const resposta = await chamar(m, quem, "POST", `${p}/${processo}/release/start`, recipientForStart, "/patios/liberacoes");
      assert.equal(resposta.status, 201, resposta.texto);
      assert.equal(await m.h.admin.impoundRelease.count({ where: { process_id: processo } }), 1, "a liberação foi gravada");
    });

    test(`T-TOP-03 ${papel}: as operações abertas chegam ao serviço no próprio pátio, da página real, sem cabeçalho e com cabeçalho falso; sem a permissão, 403`, async () => {
      const m = await mundo();
      const quem = m.pessoas.get(papel)!;
      const erros: string[] = [];
      for (const operacao of OPERACOES) {
        const permitido = operacao.permissoes.every((chave) => quem.permissoes.has(chave));
        for (const pagina of [operacao.pagina(m.a), undefined, "/pagina/que-nao-existe"]) {
          const local = { ...m.a };
          if (permitido && operacao.recursoProprio) {
            local.processo = await novoProcesso(m.h, m.org, m.a);
            if (operacao.recursoProprio === "notificacao") local.notificacao = await novaNotificacao(m.h, m.org, local.processo);
          }
          const resposta = await chamar(m, quem, operacao.metodo, operacao.caminho(local), operacao.corpo?.(local), pagina);
          const rotulo = `${papel} · ${operacao.nome} · página ${pagina ?? "nenhuma"}: ${resposta.status} ${resposta.texto}`;
          if (!permitido) {
            if (resposta.status !== 403 || resposta.reason !== "permission_required") erros.push(`devia dar 403 por permissão · ${rotulo}`);
            continue;
          }
          const esperado = operacao.sucesso ? resposta.status === operacao.sucesso : resposta.status !== 403 && resposta.status < 500;
          if (!esperado) erros.push(rotulo);
        }
      }
      assert.deepEqual(erros, []);
    });

    test(`T-TOP-03 ${papel}: fora do pátio e fora da organização, 404 em todas, e o banco não muda`, async () => {
      const m = await mundo();
      const quem = m.pessoas.get(papel)!;
      const antes = await foto(m);
      const erros: string[] = [];
      for (const operacao of OPERACOES.filter((item) => item.permissoes.every((chave) => quem.permissoes.has(chave)))) {
        for (const local of [m.b, m.fora]) {
          const resposta = await chamar(m, quem, operacao.metodo, operacao.caminho(local), operacao.corpo?.(local), operacao.pagina(local));
          if (resposta.status !== 404) erros.push(`${operacao.nome} · ${local === m.b ? "outro pátio" : "outra organização"}: ${resposta.status} ${resposta.texto}`);
        }
      }
      assert.deepEqual(erros, []);
      assert.deepEqual(await foto(m), antes);
    });
  }

  test("T-TOP-03 tarifas: o gestor com a tela desligada recebe 403 nas quatro rotas, com qualquer página, e o preço da filial B não muda", async () => {
    const m = await mundo();
    const antes = await foto(m);
    for (const papel of GESTORES) {
      const quem = await pessoa(m, `tarifas-${papel.replaceAll("_", "-")}`, [papel], true);
      assert.ok(["tariffs:read", "tariffs:create", "tariffs:update", "screen:billing_catalog"].every((chave) => quem.permissoes.has(chave)));
      await negar(m, quem, "screen:registry.tariffs");
      await negar(m, quem, "screen:patios.tariffs");
      for (const local of [m.a, m.b, m.fora]) {
        for (const pagina of ["/cadastros/tarifas", "/patios/tarifas", undefined, "/pagina/que-nao-existe"]) {
          for (const [metodo, caminho, corpo] of [
            ["GET", "/tariffs", undefined],
            ["POST", "/tariffs", { price_table_id: local.tabela, unit_price: 1, origin: "manual", name: "Diária" }],
            ["GET", `/tariffs/${local.tarifa}`, undefined],
            ["PATCH", `/tariffs/${local.tarifa}`, { unit_price: 1 }],
          ] as const) {
            const resposta = await chamar(m, quem, metodo, caminho, corpo, pagina);
            assert.deepEqual([resposta.status, resposta.reason], [403, "screen_permission_required"], `${papel} ${metodo} ${caminho} de ${pagina}: ${resposta.texto}`);
          }
        }
      }
    }
    assert.deepEqual(await foto(m), antes);
  });

  async function negar(m: Mundo, quem: Pessoa, chave: string): Promise<string> {
    const permission = await ensurePermission(m.h.admin, chave);
    const linha = await m.h.admin.userPermissionGrant.create({
      data: {
        tenant_id: m.org, user_id: quem.userId, permission_id: permission.id, effect: "deny", starts_at: new Date(Date.now() - 60_000),
        reason: "T-TOP-03", created_by: quem.userId, updated_by: quem.userId,
      },
    });
    return linha.id;
  }

  test("T-TOP-03 negação individual lida do banco: desligar a tela fecha a operação de qualquer página", async () => {
    const m = await mundo();
    const quem = await pessoa(m, "negado-patio", ["legacy_yard_operator"]);
    const processo = await novoProcesso(m.h, m.org, m.a);
    await negar(m, quem, "screen:patios.releases");
    for (const pagina of ["/patios/liberacoes", dossie({ ...m.a, processo }), undefined, "/patios/processos"]) {
      const resposta = await chamar(m, quem, "POST", `${p}/${processo}/release/start`, recipientForStart, pagina);
      assert.deepEqual([resposta.status, resposta.reason], [403, "screen_permission_required"], `${pagina}: ${resposta.texto}`);
    }
    assert.equal(await m.h.admin.impoundRelease.count({ where: { process_id: processo } }), 0);
  });

  // D-DONO-2612-TELA-DESLIGADA — negação individual gravada no banco, login real, perfis reais.
  test("tela desligada: sem os detalhes segue operando no próprio pátio; pátio de fora recusa; sem Liberações, 403", async () => {
    const m = await mundo();
    const quem = await pessoa(m, "sem-detalhes", ["legacy_yard_supervisor"]);
    const aprova = { nome: "aprovar", metodo: "POST", caminho: (l: Local) => `${p}/${l.processo}/release/approve`, corpo: () => ({}) };
    const operacoes = [...OPERACOES.filter((item) => item.nome.startsWith("liberação") || item.nome === "quitar"), aprova];
    assert.equal(operacoes.length, 6);
    await negar(m, quem, "screen:patios.processDetail");
    await negar(m, quem, "screen:patios.yardDetail");
    const processo = await novoProcesso(m.h, m.org, m.a);
    for (const operacao of operacoes) {
      const resposta = await chamar(m, quem, operacao.metodo, operacao.caminho({ ...m.a, processo }), operacao.corpo?.(m.a), "/patios/liberacoes");
      assert.ok(resposta.status !== 403 && resposta.status < 500, `${operacao.nome}: ${resposta.status} ${resposta.texto}`);
    }
    assert.equal(await m.h.admin.impoundRelease.count({ where: { process_id: processo } }), 1, "a liberação foi gravada");
    const antes = await foto(m);
    for (const operacao of operacoes) {
      for (const local of [m.b, m.fora]) {
        const resposta = await chamar(m, quem, operacao.metodo, operacao.caminho(local), operacao.corpo?.(local), "/patios/liberacoes");
        assert.equal(resposta.status, 404, `${operacao.nome}: ${resposta.texto}`);
      }
    }
    await negar(m, quem, "screen:patios.releases");
    for (const operacao of operacoes) {
      const resposta = await chamar(m, quem, operacao.metodo, operacao.caminho({ ...m.a, processo }), operacao.corpo?.(m.a), "/patios/liberacoes");
      assert.deepEqual([resposta.status, resposta.reason], [403, "screen_permission_required"], `${operacao.nome}: ${resposta.texto}`);
    }
    assert.deepEqual(await foto(m), antes);
  });

  for (const [ligado, desligado, telaNegada, aba] of [
    ["payable", "receivable", "screen:finance.receivables", "pag"],
    ["receivable", "payable", "screen:finance.payables", "rec"],
  ] as const) {
    test(`T-TOP-03 títulos: ${desligado} desligado, ${ligado} ligado`, async () => {
      const m = await mundo();
      const quem = await pessoa(m, `negado-${desligado}`, ["legacy_finance"], true);
      const base = "/financial-titles";
      const call = (method: string, path: string, body?: Record<string, unknown>, pagina?: string) =>
        requestJson(m.h.baseUrl, `/api/v1${path}`, {
          method, body,
          headers: { ...quem.headers, ...(pagina ? { "x-screen-path": pagina } : {}) },
        });
      const corpo = (direction: typeof ligado, document: string) => ({
        direction, document, account_id: m.a.conta,
        party_type: direction === "receivable" ? "customer" : "supplier",
        party_name: "Pessoa sintética", amount: 100,
        issue_date: "2027-01-10", due_date: "2027-03-10",
      });
      const semear = async (direction: typeof ligado, document: string) => {
        const result = await call("POST", base, corpo(direction, document));
        assert.equal(result.status, 201, JSON.stringify(result.body));
        const id = (result.body.data as { id: string }).id;
        assert.match(id, /^[0-9a-f-]{36}$/i);
        return id;
      };
      const ligadoId = await semear(ligado, ligado === "payable" ? "910" : "920");
      const desligadoId = await semear(desligado, desligado === "payable" ? "910" : "920");
      const baixa = { account_id: m.a.conta, amount: 100, payment_method: "pix", occurred_at: "2027-03-10" };
      const where = { tenant_id: m.org };
      const estado = async () => ({
        titulos: await m.h.admin.financialTitle.count({ where }),
        caixa: await m.h.admin.financialEntry.count({ where }),
        tituloNegado: await m.h.admin.financialTitle.findUniqueOrThrow({ where: { id: desligadoId } }),
      });
      const operacoes = (lado: typeof ligado, id: string) => [
        ["GET", `${base}?view=${lado}_open`, undefined, 200],
        ["GET", `${base}/next-document?direction=${lado}`, undefined, 200],
        ["GET", `${base}/${id}`, undefined, 200],
        ["POST", base, corpo(lado, "T-TOP-03"), 201],
        ["POST", `${base}/${id}/pay`, baixa, 201],
      ] as const;

      await negar(m, quem, telaNegada);
      const antes = await estado();
      const inexistente = randomUUID();
      const { direction: _direction, ...semDirecao } = corpo(desligado, "SEM-LADO");
      for (const pagina of ["/finance", "/finance?aba=pag", "/finance?aba=rec", undefined]) {
        for (const [method, path, body] of operacoes(desligado, desligadoId)) {
          const result = await call(method, path, body, pagina);
          assert.deepEqual([result.status, result.body.error?.reason], [403, "screen_permission_required"], `${method} ${path} de ${pagina}: ${JSON.stringify(result.body)}`);
        }
        const lista = await call("GET", base, undefined, pagina);
        if (pagina === `/finance?aba=${aba === "pag" ? "rec" : "pag"}`) {
          assert.deepEqual([lista.status, lista.body.error?.reason], [403, "screen_permission_required"]);
        } else {
          assert.equal(lista.status, 200, JSON.stringify(lista.body));
          const items = lista.body.items as { id: string; direction: string }[];
          assert.ok(items.some(({ id }) => id === ligadoId));
          assert.ok(items.every(({ id, direction }) => id !== desligadoId && direction === ligado));
        }
        for (const [query, reason, status] of [
          ["direction=invalid", "direction_forbidden", 403],
          ["view=invalid", "invalid_view", 400],
        ] as const) {
          const result = await call("GET", `${base}?${query}`, undefined, pagina);
          if (pagina === `/finance?aba=${aba === "pag" ? "rec" : "pag"}`) {
            assert.deepEqual([result.status, result.body.error?.reason], [403, "screen_permission_required"]);
          } else {
            assert.deepEqual([result.status, result.body.error?.reason], [status, reason]);
          }
          assert.equal(result.body.data, undefined);
          assert.equal(result.body.items, undefined);
        }
        for (const [method, path, body] of [
          ["GET", `${base}/next-document`, undefined],
          ["GET", `${base}/next-document?direction=invalid`, undefined],
          ["POST", base, semDirecao],
          ["POST", base, { ...semDirecao, direction: "invalid" }],
        ] as const) {
          const result = await call(method, path, body, pagina);
          assert.deepEqual([result.status, result.body.error?.reason], [400, "invalid_direction"], `${method} ${path} de ${pagina}`);
          assert.equal(result.body.data, undefined);
        }
        for (const [method, path, body] of [
          ["GET", `${base}/${inexistente}`, undefined],
          ["POST", `${base}/${inexistente}/pay`, baixa],
        ] as const) {
          const result = await call(method, path, body, pagina);
          assert.deepEqual([result.status, result.body.error?.reason], [404, "title_not_found"], `${method} ${path} de ${pagina}`);
          assert.equal(result.body.data, undefined);
        }
        assert.deepEqual(await estado(), antes, `nenhuma gravação a partir de ${pagina}`);
      }

      for (const [method, path, body, status] of operacoes(ligado, ligadoId)) {
        const result = await call(method, path, body, `/finance?aba=${aba}`);
        assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(result.body)}`);
      }
      assert.deepEqual(await estado(), { ...antes, titulos: antes.titulos + 1, caixa: antes.caixa + 1 });
    });
  }

  test("T-TOP-03 perfis somam: Operador de pátio + Gestor não perde o que o Gestor abre sozinho", async () => {
    const m = await mundo();
    const gestor = await pessoa(m, "gestor", ["manager"], true);
    const somado = await pessoa(m, "somado", ["legacy_yard_operator", "manager"], true);
    for (const caminho of ["/work-orders", "/teams", "/operations/dispatches", "/yards", "/tariffs", "/approvals/pending"]) {
      const sozinho = await chamar(m, gestor, "GET", caminho);
      const junto = await chamar(m, somado, "GET", caminho);
      assert.deepEqual([junto.status, junto.reason], [sozinho.status, sozinho.reason], `${caminho}: ${junto.texto}`);
      assert.equal(sozinho.status, 200, `${caminho}: ${sozinho.texto}`);
    }
  });
}
