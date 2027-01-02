import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { snapshotRoleLockWaiters } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { administradorDe, desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type Sessao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// B-USUARIOS-POR-PATIO, F1 — o gestor do pátio vê e cuida da gente do pátio dele, e só dela. Login de verdade, app inteiro
// (com a trava por área) e PostgreSQL sob papel sem superusuário e sem bypass de RLS; perfil, permissão e alcance gravados.
// Toda recusa compara a organização antes e depois. Quem está fora da vista responde como quem não existe, byte a byte.
const connectionString = process.env.DATABASE_URL;
const MENSAGEM =
  "Esta pessoa tem cargo igual ou maior que o seu, é de outra unidade ou cuida de acessos que você não pode mudar. Peça ao administrador da organização para fazer esta mudança.";

type Json = Record<string, any>;
type Resposta = { readonly status: number; readonly corpo: Json; readonly texto: string };
type Escopo = { readonly tipo: "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM" | "AUTHORITY"; readonly id?: string };
type Conta = { readonly userId: string; readonly email: string; readonly password: string };
type Pessoa = Conta & { readonly sessao: Sessao; readonly headers: Record<string, string> };

if (!connectionString) {
  test("B-USUARIOS-POR-PATIO db exige DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let admin: any;
  let org = "";
  let permissoes: Readonly<Record<string, readonly string[]>>;
  let catalogo: readonly string[];
  let filial = "";
  let patioA = "";
  let patioB = "";
  let equipe = "";
  let outraEquipe = "";
  const tag = randomUUID().slice(0, 8);
  const contas = new Map<string, Conta>();
  const autores = {} as Record<"gestorA" | "adminA" | "gestorAB" | "gestorFilial" | "amplo" | "gestorAmplo" | "segundo" | "soEquipe", Pessoa>;

  const TODA: Escopo = { tipo: "ORGANIZATION" };
  const emA = (): Escopo => ({ tipo: "YARD", id: patioA });
  const emB = (): Escopo => ({ tipo: "YARD", id: patioB });
  const naEquipe = (): Escopo => ({ tipo: "TEAM", id: equipe });
  const corpoDe = (...escopos: readonly Escopo[]) => ({
    scopes: escopos.map(({ tipo, id }) => ({ scope_type: tipo, ...(id ? { resource_id: id } : {}) })),
  });

  const corpoComLeitura = (previous: readonly Escopo[], ...scopes: readonly Escopo[]) => ({
    ...corpoDe(...scopes), expected_scopes: corpoDe(...previous).scopes,
  });

  async function chamar(quem: Pick<Pessoa, "headers">, metodo: string, caminho: string, corpo?: Json): Promise<Resposta> {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, "x-screen-path": "/users", ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: texto ? JSON.parse(texto) : {}, texto };
  }
  const motivo = (resposta: Resposta): string | undefined => resposta.corpo.error?.reason;

  async function gravarAlcance(cliente: any, userId: string, escopos: readonly Escopo[]): Promise<void> {
    const coluna = { BRANCH: "branch_id", YARD: "yard_id", TEAM: "team_id", AUTHORITY: "jurisdiction_profile_id" } as const;
    for (const { tipo, id } of escopos) {
      await cliente.userAccessScope.create({
        data: { tenant_id: org, user_id: userId, scope_type: tipo, created_by: userId, updated_by: userId, ...(tipo === "ORGANIZATION" ? {} : { [coluna[tipo]]: id }) },
      });
    }
  }

  async function papelDaOrg(key: string): Promise<string> {
    const papel = (await admin.role.findFirst({ where: { tenant_id: org, key } })) ?? (await admin.role.create({ data: { tenant_id: org, key, name: `Papel ${key}`, scope: "tenant" } }));
    if ((await admin.rolePermission.count({ where: { role_id: papel.id } })) === 0) {
      for (const chave of key === "tenant_admin" ? catalogo : (permissoes[key] ?? [])) {
        const permissao = await ensurePermission(admin, chave);
        await admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permissao.id } });
      }
    }
    return papel.id;
  }

  /** Pessoa com os perfis e o alcance gravados. Quem só é alvo não entra: o app limita as entradas por minuto. */
  async function conta(nome: string, perfis: readonly string[], ...escopos: readonly Escopo[]): Promise<Conta> {
    const [primeiro, ...outros] = perfis;
    await papelDaOrg(primeiro!);
    const nova = await novoUsuario(h!, org, nome, primeiro);
    for (const perfil of outros) await admin.userRoleAssignment.create({ data: { tenant_id: org, user_id: nova.userId, role_id: await papelDaOrg(perfil) } });
    await gravarAlcance(admin, nova.userId, escopos);
    contas.set(nome, nova);
    return nova;
  }
  async function entrou(quem: Conta): Promise<Pessoa> {
    const sessao = await entrar(h!, { tenantId: org, email: quem.email, password: quem.password });
    return { ...quem, sessao, headers: portador(sessao.accessToken) };
  }

  /** Tudo o que uma recusa não pode mudar. O último uso da sessão fica fora: o próprio pedido o registra. */
  async function retrato(): Promise<Json> {
    const [linha] = (await admin.$queryRawUnsafe(
      `SELECT (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM users t WHERE tenant_id = $1::uuid) AS pessoas,
              (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM user_role_assignments t WHERE tenant_id = $1::uuid) AS perfis,
              (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM user_access_scopes t WHERE tenant_id = $1::uuid) AS alcance,
              (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM user_permission_grants t WHERE tenant_id = $1::uuid) AS liberacoes,
              (SELECT md5(string_agg(t.id::text || coalesce(t.revoked_at::text, ''), '|' ORDER BY t.id)) FROM auth_sessions t WHERE tenant_id = $1::uuid) AS sessoes,
              (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1::uuid) AS trilha`,
      org,
    )) as Json[];
    return linha!;
  }
  async function semMudar<T>(rotulo: string, agir: () => Promise<T>): Promise<T> {
    const antes = await retrato();
    const saida = await agir();
    assert.deepEqual(await retrato(), antes, `${rotulo}: nada muda no banco`);
    return saida;
  }
  async function recusada(rotulo: string, pedir: () => Promise<Resposta>, status = 403, razao = "target_not_manageable"): Promise<Resposta> {
    const resposta = await semMudar(rotulo, pedir);
    assert.deepEqual([resposta.status, motivo(resposta)], [status, razao], `${rotulo}: ${resposta.texto}`);
    return resposta;
  }

  const linhas = async (userId: string): Promise<string[]> =>
    ((await admin.userAccessScope.findMany({ where: { tenant_id: org, user_id: userId } })) as Json[])
      .map((linha) => `${linha.scope_type}:${linha.branch_id ?? linha.yard_id ?? linha.team_id ?? linha.jurisdiction_profile_id ?? ""}`)
      .sort();
  const perfisDe = async (userId: string): Promise<string[]> =>
    ((await admin.userRoleAssignment.findMany({ where: { tenant_id: org, user_id: userId }, include: { role: true } })) as Json[]).map((linha) => linha.role.key as string).sort();
  const gravada = (userId: string): Promise<{ name: string; status: string }> => admin.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, status: true } });
  const sessoesVivas = (userId: string): Promise<number> => admin.authSession.count({ where: { tenant_id: org, user_id: userId, revoked_at: null } });
  const chaves = (...escopos: readonly Escopo[]) => escopos.map(({ tipo, id }) => `${tipo}:${id ?? ""}`).sort();
  const liberar = async (userId: string): Promise<string> => {
    const permissao = await ensurePermission(admin, "customers:read");
    return (await admin.userPermissionGrant.create({
      data: {
        tenant_id: org, user_id: userId, permission_id: permissao.id, effect: "allow", expires_at: new Date(Date.now() + 86_400_000),
        reason: "liberação do teste", created_by: userId, updated_by: userId,
      },
    })).id;
  };
  // Id da liberação allow já gravada (criada pelo `liberar` de outra suíte da mesma base), para não bater na chave única.
  // Se outra suíte não criou (rode isolada), cria aqui; se criou, reaproveita.
  const liberacaoExistente = async (userId: string): Promise<string> => {
    const permissao = await ensurePermission(admin, "customers:read");
    const existente = await admin.userPermissionGrant.findFirst({
      where: { tenant_id: org, user_id: userId, permission_id: permissao.id, effect: "allow", revoked_at: null },
    });
    if (existente) return (existente as Json).id;
    return (await admin.userPermissionGrant.create({
      data: {
        tenant_id: org, user_id: userId, permission_id: permissao.id, effect: "allow", expires_at: new Date(Date.now() + 86_400_000),
        reason: "liberação do teste", created_by: userId, updated_by: userId,
      },
    })).id;
  };

  const negar = async (userId: string): Promise<string> => {
    const permissao = await ensurePermission(admin, "reports:billing");
    return (await admin.userPermissionGrant.create({
      data: { tenant_id: org, user_id: userId, permission_id: permissao.id, effect: "deny", reason: "negação do teste", created_by: userId, updated_by: userId },
    })).id;
  };

  async function esperarEscritasNaTrava(pedidos: readonly Promise<Resposta>[], fragmento: string): Promise<void> {
    const resultados: string[] = [];
    for (const pedido of pedidos) {
      void pedido.then(
        (resposta) => { resultados.push(`${resposta.status} ${resposta.texto}`); },
        (erro: unknown) => { resultados.push(String(erro)); },
      );
    }
    const prazo = Date.now() + 15_000;
    for (;;) {
      const esperas = await snapshotRoleLockWaiters(admin, h!.role.roleName);
      assert.deepEqual(resultados, [], "um pedido terminou antes de esperar na trava");
      if (esperas.filter(({ query }) => query.includes(fragmento)).length >= pedidos.length) return;
      assert.ok(Date.now() < prazo, `os pedidos não chegaram à trava: ${JSON.stringify(esperas)}`);
    }
  }

  /** Prende a linha da pessoa, deixa o pedido parar nela, muda o banco e solta. */
  async function trocaNoMeio(userId: string, pedir: () => Promise<Resposta>, mudar: (tx: any) => Promise<unknown>): Promise<Resposta> {
    let pedido: Promise<Resposta> | undefined;
    await admin.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe("SELECT id FROM users WHERE id = $1::uuid FOR UPDATE", userId);
      pedido = pedir();
      await esperarEscritasNaTrava([pedido], "FROM users");
      await mudar(tx);
    }, { timeout: 180_000 });
    return pedido!;
  }

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const [{ env }, catalog] = await Promise.all([import("../src/config/env.js"), import("../src/modules/core-saas/permissions/catalog.js")]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    permissoes = catalog.ROLE_PERMISSIONS as Record<string, readonly string[]>;
    catalogo = catalog.PERMISSION_CATALOG;
    const [postura] = (await h.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });

    const base = await novaOrganizacao(h, "usuarios-patio", { roleKey: "viewer" });
    org = base.tenantId;
    contas.set("base", { userId: base.userId, email: base.email, password: "" });
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    // Perfil pedido pela rota é resolvido pela linha GLOBAL; num banco só migrado ela não existe.
    // Ela precisa existir COM as permissões: o T-08 passa a usar a do administrador. O provisionamento é o do deploy, idempotente.
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: process.env, stdio: "pipe", timeout: 900_000 });
    for (const key of ["operator", "viewer", "support", "legacy_consultation", "legacy_unit_manager", "tenant_admin"]) {
      const papel = await ensureSharedGlobalRole(admin, { key });
      if (papel.created) h.createdGlobalRoleIds.push(papel.id);
    }
    filial = (await admin.branch.create({ data: { tenant_id: org, name: `Filial ${tag}`, code: `F${tag}`, kind: "FILIAL" } })).id;
    patioA = (await admin.yard.create({ data: { tenant_id: org, branch_id: filial, name: `Pátio A ${tag}`, address: "Rua Um" } })).id;
    const filialB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, org);
    patioB = (await admin.yard.create({ data: { tenant_id: org, branch_id: filialB, name: `Pátio B ${tag}`, address: "Rua Dois" } })).id;
    equipe = (await admin.team.create({ data: { tenant_id: org, name: `Equipe ${tag}` } })).id;
    outraEquipe = (await admin.team.create({ data: { tenant_id: org, name: `Outra equipe ${tag}` } })).id;

    const GESTOR = ["legacy_unit_manager"];
    autores.gestorA = await entrou(await conta("gestorA", GESTOR, emA()));
    autores.adminA = await entrou(await conta("adminA", ["tenant_admin"], emA()));
    autores.gestorAB = await entrou(await conta("gestorAB", GESTOR, emA(), emB()));
    autores.gestorFilial = await entrou(await conta("gestorFilial", GESTOR, { tipo: "BRANCH", id: filial }));
    autores.amplo = await entrou(await conta("amplo", ["tenant_admin"], TODA));
    autores.gestorAmplo = await entrou(await conta("gestorAmplo", GESTOR, TODA));
    autores.segundo = await entrou(await conta("segundo", ["tenant_admin"]));
    autores.soEquipe = await entrou(await conta("soEquipe", GESTOR, naEquipe()));
    await conta("operadorA", ["operator"], emA());
    await conta("operadorAB", ["operator"], emA(), emB());
    await conta("operadorB", ["operator"], emB());
    await conta("tecnicoA", ["field_technician"], emA());
    await conta("comEquipeA", ["operator", "viewer"], emA(), naEquipe());
    await conta("inteiraComum", ["operator"], TODA);
    await conta("semPatio", ["operator"]);
    const antiga = await conta("filialAntiga", ["operator"]);
    await admin.user.update({ where: { id: antiga.userId }, data: { branch_id: filial } });
    for (const [nome, escopos] of [["inativoA", [emA()]], ["inativoB", [emB()]], ["inativoAB", [emA(), emB()]]] as const) {
      const inativa = await conta(nome, ["operator", "viewer"], ...escopos);
      await admin.user.update({ where: { id: inativa.userId }, data: { status: "inactive" } });
    }
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("T-USR-21 a 26: resets, sessões, histórico e auditoria ocultam pessoa fora do pátio", async () => {
    const autor = autores.adminA;
    const alvo = contas.get("operadorB")!;
    const inativo = contas.get("inativoB")!;
    const sessao = await entrou(alvo);
    const sessionId = (await admin.authSession.findFirstOrThrow({ where: { tenant_id: org, user_id: alvo.userId, revoked_at: null }, orderBy: { created_at: "desc" } })).id;
    for (const suffix of ["reset-password", "reset-second-factor"]) {
      for (const id of [alvo.userId, inativo.userId]) {
        const antes = await retrato();
        const resposta = await chamar(autor, "POST", `/auth/users/${id}/${suffix}`);
        const ausente = await chamar(autor, "POST", `/auth/users/${randomUUID()}/${suffix}`);
        assert.equal(resposta.status, 404, resposta.texto);
        assert.deepEqual(resposta.corpo, ausente.corpo);
        assert.deepEqual(await retrato(), antes);
      }
      const misto = contas.get("operadorAB")!;
      const maior = await chamar(autor, "POST", `/auth/users/${misto.userId}/${suffix}`);
      assert.deepEqual([maior.status, motivo(maior)], [403, "target_not_manageable"], maior.texto);

      const comEquipe = contas.get("comEquipeA")!;
      const antes = await retrato();
      const equipeNaoAlcancada = await chamar(autor, "POST", `/auth/users/${comEquipe.userId}/${suffix}`);
      assert.deepEqual([equipeNaoAlcancada.status, motivo(equipeNaoAlcancada)], [403, "target_not_manageable"], equipeNaoAlcancada.texto);
      assert.deepEqual(await retrato(), antes);
    }
    for (const path of ["/sessions", "/sessions/access-history"]) {
      const invisivel = await chamar(autor, "GET", `${path}?userId=${alvo.userId}`);
      const ausente = await chamar(autor, "GET", `${path}?userId=${randomUUID()}`);
      assert.equal(invisivel.status, 200, invisivel.texto);
      assert.deepEqual(invisivel.corpo, ausente.corpo);
      const amplo = await chamar(autores.amplo, "GET", `${path}?userId=${alvo.userId}`);
      assert.equal(amplo.status, 200, amplo.texto);
      assert.ok(amplo.corpo.data.length > 0, amplo.texto);
    }
    const negada = await chamar(autor, "POST", `/sessions/${sessionId}/revoke`);
    const ausente = await chamar(autor, "POST", `/sessions/${randomUUID()}/revoke`);
    assert.equal(negada.status, 404, negada.texto);
    assert.deepEqual(negada.corpo, ausente.corpo);
    assert.equal((await admin.authSession.findUniqueOrThrow({ where: { id: sessionId } })).revoked_at, null);
    const trilha = await chamar(autor, "GET", `/audit-events?actorId=${alvo.userId}`);
    const semTrilha = await chamar(autor, "GET", `/audit-events?actorId=${randomUUID()}`);
    assert.equal(trilha.status, 200, trilha.texto);
    assert.deepEqual(trilha.corpo, semTrilha.corpo);
    assert.ok(sessao.sessao.accessToken);
    for (const suffix of ["reset-password", "reset-second-factor"]) {
      const controle = await conta(`controle-${suffix}`, ["operator"], emB());
      const sucesso = await chamar(autores.amplo, "POST", `/auth/users/${controle.userId}/${suffix}`);
      assert.equal(sucesso.status, 200, sucesso.texto);
    }
  });

  test("T-01 quem aparece na lista para quem", async (t) => {
    // Oráculo escrito à mão a partir da tabela aprovada: "mexe" vê e pode mudar; "ve" só vê; quem não está na linha não aparece.
    const doPatioA = ["adminA", "operadorA", "tecnicoA", "comEquipeA", "inativoA"];
    const dosDois = ["operadorAB", "inativoAB"];
    const daEmpresa = ["amplo", "gestorAmplo", "segundo", "inteiraComum"];
    const doPatioB = ["operadorB", "inativoB", "controle-reset-password", "controle-reset-second-factor"];
    const todos = [...contas.keys()];
    const esperado: Record<string, { readonly mexe: readonly string[]; readonly ve: readonly string[] }> = {
      gestorA: { mexe: doPatioA, ve: ["gestorA", "gestorAB", "gestorFilial", "filialAntiga", ...dosDois, ...daEmpresa] },
      adminA: { mexe: [...doPatioA.filter((nome) => nome !== "adminA"), "gestorA"], ve: ["adminA", "gestorAB", "gestorFilial", "filialAntiga", ...dosDois, ...daEmpresa] },
      gestorAB: { mexe: [...doPatioA, "gestorA", ...dosDois, ...doPatioB], ve: ["gestorAB", "gestorFilial", "filialAntiga", ...daEmpresa] },
      gestorFilial: { mexe: [...doPatioA, "gestorA", "filialAntiga"], ve: ["gestorFilial", "gestorAB", ...dosDois, ...daEmpresa] },
      soEquipe: { mexe: [], ve: ["soEquipe"] },
      amplo: { mexe: todos, ve: [] },
      gestorAmplo: { mexe: todos, ve: [] },
      segundo: { mexe: todos, ve: [] },
    };
    const nomeDe = new Map([...contas].map(([nome, { userId }]) => [userId, nome]));

    for (const [autor, { mexe, ve }] of Object.entries(esperado)) {
      await t.test(autor, async () => {
        const resposta = await chamar(autores[autor as keyof typeof autores], "GET", "/users?limit=100");
        assert.equal(resposta.status, 200, resposta.texto);
        const vistos = (resposta.corpo.data as Json[]).map((pessoa) => `${nomeDe.get(pessoa.id)}:${pessoa.manageable ? "mexe" : "ve"}`).sort();
        assert.deepEqual(vistos, [...mexe.map((nome) => `${nome}:mexe`), ...ve.map((nome) => `${nome}:ve`)].sort());
        // F2 (plano §2): o viewer também traz os perfis que o autor pode dar; a forma segue fechada.
        // F2 (plano §2, trem AE): o viewer também informa os alcances que o autor pode conceder quando não vê a empresa inteira
        // (a forma segue fechada — nenhuma outra chave).
        const viewer = resposta.corpo.viewer as Json;
        assert.deepEqual(Object.keys(viewer).sort(), ["assignableRoles", ...(viewer.wholeCompany ? [] : ["assignableScopeIds"]), "wholeCompany"].sort());
        assert.equal((resposta.corpo.viewer as Json).wholeCompany, mexe.length === todos.length);
        // Quem sumiu não deixa rastro em nenhum outro campo da resposta.
        for (const [nome, { userId, email }] of contas) {
          if (mexe.includes(nome) || ve.includes(nome)) continue;
          assert.ok(!resposta.texto.includes(userId) && !resposta.texto.includes(email), `${autor} não recebe nada de ${nome}`);
        }
      });
    }

    await t.test("conta do sistema antigo: o restrito só vê a de pessoa que ele vê", async () => {
      const lote = await admin.legacyImportBatch.create({ data: { tenant_id: org, source_snapshot: "s", extractor_version: "1", transformer_version: "t", dictionary_version: "d", scope: "people" } });
      const antigas: Record<string, string> = {};
      for (const [nome, userId] of [["deA", contas.get("inativoA")!.userId], ["deB", contas.get("inativoB")!.userId], ["semPessoa", null]] as const) {
        const registro = await admin.historicalRecord.create({
          data: { tenant_id: org, source_system: "patio_legacy", source_table: "usuarios", source_key: nome, record_class: "historical", period_state: "closed", payload: { us_nome: `Antiga ${nome}` }, payload_schema_version: "usuarios@1" },
        });
        antigas[nome] = (await admin.legacyUserReconciliation.create({
          data: {
            tenant_id: org, source_system: "patio_legacy", source_table: "usuarios", source_key: nome, cutoff_at: new Date("2026-06-01T00:00:00.000Z"),
            business_timezone: "America/Sao_Paulo", historical_record_id: registro.id, import_batch_id: lote.id, user_id: userId,
            ...(userId
              ? { status: "awaiting_invitation", reason: "eligible_recent_activity", next_action: "invite_in_m11_05" }
              : { status: "blocked_historical", reason: "legacy_inactive", next_action: "request_reactivation_review" }),
          },
        })).id;
      }
      const vistasPor = async (quem: Pessoa) => ((await chamar(quem, "GET", "/users")).corpo.legacyAccounts as Json[]).map((item) => item.reference as string).sort();
      assert.deepEqual(await vistasPor(autores.adminA), [antigas.deA]);
      assert.deepEqual(await vistasPor(autores.amplo), Object.values(antigas).sort());
    });
  });

  test("T-02 quem nao se ve responde como o inexistente", async (t) => {
    const validade = new Date(Date.now() + 86_400_000).toISOString();
    const deB = contas.get("operadorB")!;
    const liberacaoDeB = await liberar(deB.userId);
    const liberacaoDeA = await liberar(contas.get("operadorA")!.userId);
    const pedidos: ReadonlyArray<readonly [string, string, string, Json | undefined]> = [
      ["detalhe", "GET", "", undefined],
      ["renomear", "PATCH", "", { name: "Outro nome" }],
      ["bloquear", "PATCH", "", { status: "inactive" }],
      ["perfil que não existe", "PATCH", "", { roles: ["perfil_inventado"] }],
      ["perfil que o autor não dá", "PATCH", "", { roles: ["super_admin"] }],
      ["lista de perfis vazia", "PATCH", "", { roles: [] }],
      ["nome vazio", "PATCH", "", { name: " " }],
      ["situação inventada", "PATCH", "", { status: "x" }],
      ["corpo vazio", "PATCH", "", {}],
      ["alcance", "GET", "/access-scope", undefined],
      ["trocar o alcance", "PUT", "/access-scope", { scopes: [] }],
      ["trocar o alcance com corpo inválido", "PUT", "/access-scope", { scopes: "x" }],
    ];
    const liberacoes: typeof pedidos = [
      ["liberações", "GET", "/permission-grants", undefined],
      ["liberar", "POST", "/permission-grants", { permission: "customers:read", effect: "allow", reason: "motivo", expiresAt: validade }],
      ["liberar com efeito inválido", "POST", "/permission-grants", { effect: "x" }],
      ["liberar permissão que não existe", "POST", "/permission-grants", { permission: "x", effect: "deny", reason: "motivo" }],
      ["tirar a liberação", "DELETE", `/permission-grants/${liberacaoDeB}`, { reason: "motivo" }],
      ["tirar a liberação sem motivo", "DELETE", `/permission-grants/${liberacaoDeB}`, {}],
    ];
    const invisiveis = [
      ["de outro pátio", deB.userId],
      ["em maiúsculas", deB.userId.toUpperCase()],
      ["sem pátio", contas.get("semPatio")!.userId],
      ["só com equipe", contas.get("soEquipe")!.userId],
    ] as const;

    await t.test("liberação de outra pessoa na URL responde como a que não existe, para todo autor", async () => {
      const dono = await entrou(deB);
      const deA = contas.get("operadorA")!.userId;
      const inventada = await chamar(autores.amplo, "DELETE", `/users/${deA}/permission-grants/${randomUUID()}`, { reason: "motivo" });
      assert.deepEqual([inventada.status, motivo(inventada)], [404, "grant_not_found"]);
      for (const autor of ["amplo", "segundo", "adminA"] as const) {
        const resposta = await recusada(autor, () => chamar(autores[autor], "DELETE", `/users/${deA}/permission-grants/${liberacaoDeB}`, { reason: "motivo" }), 404, "grant_not_found");
        assert.equal(resposta.texto, inventada.texto, autor);
      }
      assert.equal((await admin.userPermissionGrant.findUniqueOrThrow({ where: { id: liberacaoDeB } })).revoked_at, null);
      assert.equal((await chamar(dono, "GET", "/me")).status, 200, "a sessão da dona da liberação segue viva");
    });

    await t.test("o serviço confere a dona da liberação de novo, sem depender da rota", async () => {
      const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      ]);
      const servico = new PrismaCoreSaasService(new PrismaCoreSaasStore(h!.client), h!.client);
      const ator = { tenantId: org, userId: autores.amplo.userId, roles: ["tenant_admin"], permissions: [] } as never;
      await semMudar("serviço", () =>
        assert.rejects(
          servico.revokeUserPermissionGrant(liberacaoDeB, org, ator, "motivo", contas.get("operadorA")!.userId),
          (erro: Json) => erro.statusCode === 404 && erro.reason === "grant_not_found",
        ),
      );
    });

    for (const [autor, lista] of [["gestorA", pedidos], ["adminA", [...pedidos, ...liberacoes]]] as const) {
      await t.test(autor, async () => {
        const quem = autores[autor];
        await semMudar(autor, async () => {
          const inventado = randomUUID();
          for (const [rotulo, metodo, sufixo, corpo] of lista) {
            const inexistente = await chamar(quem, metodo, `/users/${inventado}${sufixo}`, corpo);
            assert.equal(inexistente.status, rotulo === "tirar a liberação sem motivo" ? 400 : 404, `${rotulo}: ${inexistente.texto}`);
            for (const [qual, id] of invisiveis) {
              const resposta = await chamar(quem, metodo, `/users/${id}${sufixo}`, corpo);
              assert.deepEqual(
                [resposta.status, resposta.texto.replaceAll(id, "ID")],
                [inexistente.status, inexistente.texto.replaceAll(inventado, "ID")],
                `${rotulo} · pessoa ${qual}`,
              );
            }
          }
        });
        // Controle: a do pátio dele responde.
        assert.equal((await chamar(quem, "GET", `/users/${contas.get("operadorA")!.userId}`)).status, 200);
      });
    }

    await t.test("quem se vê e é maior que o autor: 403; a do pátio dele, passa; ninguém restrito libera para si", async () => {
      const { adminA } = autores;
      const deAB = contas.get("operadorAB")!.userId;
      const liberacaoDeAB = await liberar(deAB);
      assert.equal((await chamar(adminA, "GET", `/users/${deAB}/permission-grants`)).status, 200);
      const nova = { permission: "customers:read", effect: "allow", reason: "motivo", expiresAt: validade };
      assert.equal((await recusada("liberar", () => chamar(adminA, "POST", `/users/${deAB}/permission-grants`, nova))).corpo.error.message, MENSAGEM);
      await recusada("tirar", () => chamar(adminA, "DELETE", `/users/${deAB}/permission-grants/${liberacaoDeAB}`, { reason: "motivo" }));
      await recusada("para si", () => chamar(adminA, "POST", `/users/${adminA.userId}/permission-grants`, nova), 403, "individual_grant_self_forbidden");
      const deA = contas.get("operadorA")!.userId;
      assert.equal((await chamar(adminA, "GET", `/users/${deA}/permission-grants`)).corpo.data[0].id, liberacaoDeA);
      assert.equal((await chamar(adminA, "DELETE", `/users/${deA}/permission-grants/${liberacaoDeA}`, { reason: "motivo" })).status, 204);
      assert.equal((await chamar(adminA, "POST", `/users/${deA}/permission-grants`, nova)).status, 200);
    });
  });

  test("M06-02 P8: concessão sem prazo é gravada e revogada pela rota", async () => {
    const permission = "customers:read"; // chave não financeira que o administrador da fixture possui
    const person = contas.get("operadorA")!;
    const path = `/users/${person.userId}/permission-grants`;
    const created = await chamar(autores.adminA, "POST", path, {
      permission, effect: "allow", reason: "Correção de retirada", expiresAt: null,
    });
    assert.equal(created.status, 200, created.texto);
    assert.equal(created.corpo.data.permission, permission);
    assert.equal(created.corpo.data.expiresAt, null);
    const id = created.corpo.data.id;
    const persisted = await admin.userPermissionGrant.findUniqueOrThrow({ where: { id } });
    assert.equal(persisted.expires_at, null);
    const revoked = await chamar(autores.adminA, "DELETE", `${path}/${id}`, { reason: "Fim da delegação" });
    assert.equal(revoked.status, 204, revoked.texto);
    assert.ok((await admin.userPermissionGrant.findUniqueOrThrow({ where: { id } })).revoked_at);
  });

  test("T-03 o Joao demitido no sabado", async () => {
    const { gestorA } = autores;
    const joao = await conta("joao", ["legacy_yard_operator", "legacy_complement_manage_users"], emA());
    const celular = await entrou(joao);
    const balcao = await entrou(joao);
    const colega = await entrou(contas.get("operadorA")!);
    for (const quem of [celular, balcao, colega]) assert.equal((await chamar(quem, "GET", "/me")).status, 200);
    const outras = async () =>
      ((await admin.authSession.findMany({ where: { tenant_id: org, NOT: { user_id: joao.userId } }, orderBy: { id: "asc" } })) as Json[]).map((sessao) => `${sessao.id}:${sessao.revoked_at}`);
    const antes = await outras();

    const lista = await chamar(gestorA, "GET", "/users?limit=100");
    assert.equal(lista.status, 200, lista.texto);
    const achado = (lista.corpo.data as Json[]).find((pessoa) => pessoa.email === joao.email);
    assert.equal(achado?.manageable, true, "o gestor acha o João na lista");
    const bloqueio = await chamar(gestorA, "PATCH", `/users/${achado!.id}`, { status: "inactive" });
    assert.equal(bloqueio.status, 200, bloqueio.texto);
    assert.equal((await gravada(joao.userId)).status, "inactive");

    for (const quem of [celular, balcao]) {
      assert.equal((await chamar(quem, "GET", "/me")).status, 401, "o pedido seguinte cai, nos dois aparelhos");
      const renovou = await chamar({ headers: {} }, "POST", "/auth/refresh", { refreshToken: quem.sessao.refreshToken });
      assert.ok([401, 403].includes(renovou.status), `não renova: ${renovou.status}`);
    }
    const denovo = await chamar({ headers: {} }, "POST", "/auth/login", { tenantId: org, email: joao.email, password: joao.password });
    assert.ok([401, 403].includes(denovo.status), `não entra de novo: ${denovo.status}`);
    assert.equal(await sessoesVivas(joao.userId), 0);
    assert.equal((await chamar(colega, "GET", "/me")).status, 200, "o colega segue dentro");
    assert.equal((await chamar(gestorA, "GET", "/me")).status, 200);
    assert.deepEqual(await outras(), antes, "nenhuma outra sessão cai");
  });

  test("T-04 editar, bloquear, reativar e tirar perfil so dentro do que alcanca", async (t) => {
    for (const autor of ["gestorA", "adminA"] as const) {
      await t.test(autor, async () => {
        const quem = autores[autor];
        const deAtivo = [{ name: "Outro nome" }, { status: "inactive" }, { roles: ["support"] }, { name: "Outro nome", roles: ["operator"] }];
        for (const [maior, atos] of [
          ["operadorAB", deAtivo],
          ["inteiraComum", deAtivo],
          ["filialAntiga", deAtivo],
          ["inativoAB", [{ status: "active" }, { roles: ["viewer"] }]],
        ] as const) {
          const id = contas.get(maior)!.userId;
          assert.equal((await chamar(quem, "GET", `/users/${id}`)).status, 200, `${maior} é visível`);
          for (const ato of atos) {
            const resposta = await recusada(`${maior} ${JSON.stringify(ato)}`, () => chamar(quem, "PATCH", `/users/${id}`, ato));
            assert.equal(resposta.corpo.error.message, MENSAGEM);
          }
        }
        // Dentro do alcance, os quatro atos passam.
        const alvo = await conta(`alvo-${autor}`, ["operator", "viewer"], emA());
        const editar = async (ato: Json) => {
          const resposta = await chamar(quem, "PATCH", `/users/${alvo.userId}`, ato);
          assert.equal(resposta.status, 200, `${JSON.stringify(ato)}: ${resposta.texto}`);
        };
        await editar({ name: "Nome novo" });
        await editar({ status: "inactive" });
        await editar({ status: "active" });
        await editar({ roles: ["viewer"], expected_roles: ["operator", "viewer"] });
        assert.deepEqual([await gravada(alvo.userId), await perfisDe(alvo.userId)], [{ name: "Nome novo", status: "active" }, ["viewer"]]);
        // A própria pessoa troca o próprio nome e nunca o próprio alcance, com o id escrito de qualquer jeito.
        assert.equal((await chamar(quem, "PATCH", `/users/${quem.userId}`, { name: `Eu ${autor}` })).status, 200);
        await recusada("bloquear a si", () => chamar(quem, "PATCH", `/users/${quem.userId.toUpperCase()}`, { status: "inactive" }), 409, "cannot_deactivate_self");
        for (const id of [quem.userId, quem.userId.toUpperCase()]) {
          await recusada("o próprio alcance", () => chamar(quem, "PUT", `/users/${id}/access-scope`, { scopes: [] }), 403, "own_scope_forbidden");
        }
      });
    }
  });

  test("T-05 reduzir o alcance de superior e mexer nele", async () => {
    const { gestorAmplo } = autores;
    const administrador = await conta("admin-superior", ["tenant_admin", "legacy_yard_operator"], emA(), emB());
    const outroGestor = await conta("gestor-igual", ["legacy_unit_manager"], emA());
    for (const superior of [administrador, outroGestor]) {
      for (const escopos of [[], [emB()], [emA(), emB(), naEquipe()], [TODA]]) {
        const resposta = await recusada("superior", () => chamar(gestorAmplo, "PUT", `/users/${superior.userId}/access-scope`, corpoDe(...escopos)));
        assert.equal(resposta.corpo.error.message, MENSAGEM);
      }
    }
    // Reenviar o mesmo conjunto, em outra ordem e repetido, não é mudar: 200 e nada muda.
    const reenvio = await semMudar("reenvio", () => chamar(gestorAmplo, "PUT", `/users/${administrador.userId}/access-scope`, corpoComLeitura([emA(), emB()], emB(), emA(), emB())));
    assert.equal(reenvio.status, 200, reenvio.texto);
    assert.equal(reenvio.corpo.data.scopes.length, 2);
    assert.equal((await semMudar("sem linha", () => chamar(gestorAmplo, "PUT", `/users/${autores.segundo.userId}/access-scope`, corpoComLeitura([])))).status, 200);

    // Abaixo dele, muda: o operador e o operador que cuida de acessos.
    for (const perfis of [["legacy_yard_operator"], ["legacy_yard_operator", "legacy_complement_manage_users"]]) {
      const alvo = await conta(`abaixo-${perfis.length}`, perfis, emA());
      const troca = await chamar(gestorAmplo, "PUT", `/users/${alvo.userId}/access-scope`, corpoComLeitura([emA()], emB()));
      assert.equal(troca.status, 200, troca.texto);
      assert.deepEqual(await linhas(alvo.userId), chaves(emB()));
    }
    // O administrador segue mudando qualquer um.
    assert.equal((await chamar(autores.amplo, "PUT", `/users/${outroGestor.userId}/access-scope`, corpoComLeitura([emA()], emB()))).status, 200);
  });

  test("T-06 somar perfil a superior nao derruba a sessao dele", async () => {
    const { gestorAmplo, amplo } = autores;
    const superior = await conta("superior-soma", ["legacy_unit_manager"], emA());
    const sessao = await entrou(superior);
    for (const roles of [["legacy_unit_manager", "legacy_consultation"], ["legacy_consultation"]]) {
      await recusada(roles.join("+"), () => chamar(gestorAmplo, "PATCH", `/users/${superior.userId}`, { roles }));
    }
    const igual = await chamar(gestorAmplo, "PATCH", `/users/${superior.userId}`, { roles: ["legacy_unit_manager"], expected_roles: ["legacy_unit_manager"] });
    assert.equal(igual.status, 200, `reenviar igual não é mudança: ${igual.texto}`);
    assert.equal((await chamar(sessao, "GET", "/me")).status, 200, "a sessão segue viva");
    assert.equal((await chamar(amplo, "PATCH", `/users/${superior.userId}`, { roles: ["legacy_unit_manager", "legacy_consultation"], expected_roles: ["legacy_unit_manager"] })).status, 200);
    assert.equal(await sessoesVivas(superior.userId), 0, "controle: somar de verdade encerra a sessão");
  });

  test("T-07 equipe gravada nao protege nem se perde", async () => {
    const { gestorA, gestorAB } = autores;
    const { userId: id } = await conta("equipe-alvo", ["operator", "viewer"], emA(), naEquipe());
    for (const ato of [{ name: "Com equipe", roles: ["operator", "viewer"], status: "active" }, { roles: ["operator"] }, { status: "inactive" }, { status: "active" }]) {
      const resposta = await chamar(gestorA, "PATCH", `/users/${id}`, {
        ...ato, ...("roles" in ato ? { expected_roles: await perfisDe(id) } : {}),
      });
      assert.equal(resposta.status, 200, `${JSON.stringify(ato)}: ${resposta.texto}`);
    }
    // Trocar o pátio mantendo a equipe que ele não tem; dar outra equipe, não.
    const troca = await chamar(gestorAB, "PUT", `/users/${id}/access-scope`, corpoComLeitura([emA(), naEquipe()], emB(), naEquipe()));
    assert.equal(troca.status, 200, troca.texto);
    assert.deepEqual(await linhas(id), chaves(emB(), naEquipe()));
    const comOutra = corpoDe(emB(), naEquipe(), { tipo: "TEAM", id: outraEquipe });
    await recusada("dar outra equipe", () => chamar(gestorAB, "PUT", `/users/${id}/access-scope`, comOutra), 403, "scope_not_grantable");
    await recusada("dar a equipe a quem não a tem", () => chamar(gestorAB, "PUT", `/users/${contas.get("operadorA")!.userId}/access-scope`, corpoDe(emA(), naEquipe())), 403, "scope_not_grantable");
  });

  test("T-08 segundo administrador sem alcance gravado", async () => {
    const { segundo } = autores;
    assert.deepEqual(await linhas(segundo.userId), []);
    const edicao = await chamar(segundo, "PATCH", `/users/${segundo.userId}`, {
      name: "Administrador legado renomeado",
      roles: ["tenant_admin"],
      expected_roles: ["tenant_admin"],
    });
    assert.equal(edicao.status, 200, edicao.texto);
    assert.deepEqual(await linhas(segundo.userId), []);
    const alvo = await conta("alvo-segundo", ["operator"], emB());
    assert.ok(((await chamar(segundo, "GET", "/users?limit=100")).corpo.data as Json[]).some((pessoa) => pessoa.id === alvo.userId));
    assert.equal((await chamar(segundo, "PATCH", `/users/${alvo.userId}`, { name: "Pelo segundo" })).status, 200);
    const convite = await chamar(segundo, "POST", `/auth/users/${alvo.userId}/invite`, {});
    assert.ok(![403, 404].includes(convite.status), convite.texto);
    assert.equal((await chamar(segundo, "PUT", `/users/${alvo.userId}/access-scope`, corpoComLeitura([emB()], emA()))).status, 200);
    assert.deepEqual(await linhas(alvo.userId), chaves(emA()));
  });

  test("T-ADMIN-ALCANCE-GRAVADO administrador ativo pode trocar o alcance, mas nao esvaziar", async () => {
    const { amplo } = autores;
    const alvo = await conta("admin-alcance-gravado", ["tenant_admin"], emA());
    const caminho = `/users/${alvo.userId}/access-scope`;
    assert.equal((await gravada(alvo.userId)).status, "active");

    const esvaziar = await chamar(amplo, "PUT", caminho, corpoComLeitura([emA()]));
    assert.deepEqual(
      [esvaziar.status, motivo(esvaziar), await linhas(alvo.userId)],
      [422, "access_scope_required", chaves(emA())],
      esvaziar.texto,
    );

    const trocar = await chamar(amplo, "PUT", caminho, corpoComLeitura([emA()], emB()));
    assert.equal(trocar.status, 200, trocar.texto);
    assert.deepEqual(await linhas(alvo.userId), chaves(emB()));

    const comum = await conta("operador-esvazia-alcance", ["operator"], emA());
    const esvaziarComum = await chamar(amplo, "PUT", `/users/${comum.userId}/access-scope`, corpoComLeitura([emA()]));
    assert.equal(esvaziarComum.status, 200, esvaziarComum.texto);
    assert.deepEqual(await linhas(comum.userId), []);
  });

  test("T-PROMOCAO-ALCANCE: promover a administrador exige alcance gravado", async () => {
    const alvo = await conta("promocao-alcance", ["operator"]);
    // A filial do cadastro dá alcance efetivo, mas ainda não há uma linha em user_access_scopes.
    await admin.user.update({ where: { id: alvo.userId }, data: { branch_id: filial } });
    const { sessao } = await entrou(alvo);
    const sessaoGravada = () => admin.authSession.findUniqueOrThrow({
      where: { id: sessao.sessionId },
      select: { revoked_at: true },
    });
    assert.deepEqual(await perfisDe(alvo.userId), ["operator"]);
    assert.deepEqual(await linhas(alvo.userId), []);
    assert.equal((await sessaoGravada()).revoked_at, null);

    const promover = () => chamar(autores.amplo, "PATCH", `/users/${alvo.userId}`, {
      name: "Pessoa promovida",
      roles: ["tenant_admin"],
      expected_roles: ["operator"],
    });
    const antes = await retrato();
    const recusada = await promover();
    assert.deepEqual([recusada.status, motivo(recusada)], [422, "access_scope_required"], recusada.texto);
    assert.deepEqual(await retrato(), antes, "a recusa preserva pessoa, papéis, alcance, sessão e auditoria");

    await gravarAlcance(admin, alvo.userId, [emA()]);
    const aceita = await promover();
    assert.equal(aceita.status, 200, aceita.texto);
    assert.deepEqual(await perfisDe(alvo.userId), ["tenant_admin"]);
    assert.deepEqual(await linhas(alvo.userId), chaves(emA()));
    assert.notEqual((await sessaoGravada()).revoked_at, null);
  });

  test("T-10 leitura em lote igual a individual", async () => {
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    const diaria = (await admin.serviceCatalog.create({ data: { tenant_id: org, name: `Diária ${tag}` } })).id;
    const autoridade = (await admin.jurisdictionProfile.create({
      data: { tenant_id: org, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: diaria, release_requirements: [] },
    })).id;
    await admin.yard.create({ data: { tenant_id: org, branch_id: filial, name: `Pátio C ${tag}`, address: "Rua Três" } });
    const daAutoridade = await conta("autoridade", ["operator"], { tipo: "AUTHORITY", id: autoridade });
    const adminAntigo = await conta("admin-filial-antiga", ["tenant_admin"]);
    const adminAntigoComPatio = await conta("admin-filial-e-patio", ["tenant_admin"], emB());
    for (const { userId } of [adminAntigo, adminAntigoComPatio]) await admin.user.update({ where: { id: userId }, data: { branch_id: filial } });

    // Cada consulta que a leitura faz, contada na própria transação.
    let consultas = 0;
    const contando = (tx: any) =>
      new Proxy(tx, {
        get(dentro, nome) {
          const valor = dentro[nome];
          if (typeof valor === "function") return valor.bind(dentro);
          if (typeof valor !== "object" || valor === null) return valor;
          return new Proxy(valor, { get: (modelo, acao) => (...args: unknown[]) => { consultas += 1; return modelo[acao](...args); } });
        },
      });
    const cliente = { $transaction: (trabalho: (tx: unknown) => unknown) => (h!.client as any).$transaction((tx: any) => trabalho(contando(tx))) };
    const repositorio = new RlsUserAccessScopeRepository(cliente as never);
    const nomes = [...contas.keys()];
    const ids = nomes.map((nome) => contas.get(nome)!.userId);
    const lote = await repositorio.readEffectiveReachForTenantUsers(ids, org);
    const simples = (escopo: any) => ({ inteira: escopo.organizationWide, ...Object.fromEntries(["branchIds", "yardIds", "teamIds", "authorityIds"].map((campo) => [campo, [...escopo[campo]].sort()])) });
    for (const [indice, userId] of ids.entries()) {
      assert.deepEqual(simples(lote.get(userId)), simples(await repositorio.readEffectiveReachForTenant(userId, org)), nomes[indice]);
    }
    // Contra o verde vazio: as formas existem de fato.
    assert.equal(lote.get(adminAntigo.userId)!.organizationWide, true);
    assert.equal(lote.get(adminAntigoComPatio.userId)!.organizationWide, false);
    assert.equal(lote.get(contas.get("filialAntiga")!.userId)!.yardIds.size, 2);
    assert.deepEqual([...lote.get(daAutoridade.userId)!.authorityIds], [autoridade]);

    const muitos = Array.from({ length: 50 }, () => randomUUID());
    await admin.user.createMany({ data: muitos.map((id) => ({ id, tenant_id: org, name: "Pessoa do lote", email: `${id}@example.com`, status: "active" })) });
    const contar = async (quais: readonly string[]) => {
      consultas = 0;
      assert.equal((await repositorio.readEffectiveReachForTenantUsers(quais, org)).size, quais.length);
      return consultas;
    };
    // trem AB (d15grupo F8, c201f33eb): o leitor canônico deriva pátios e consolida uma consulta; o guarda
    // continua sendo a igualdade entre 5 e 50 pessoas — que não cresce — e não o número absoluto.
    assert.deepEqual([await contar(muitos.slice(0, 5)), await contar(muitos)], [3, 3], "o número de consultas não cresce com as pessoas");
    // De outra organização não vem nada.
    const alheia = await novaOrganizacao(h!, "usuarios-patio-outra");
    assert.equal((await repositorio.readEffectiveReachForTenantUsers([alheia.userId], org)).size, 0);
  });

  test("T-11 alcance trocado no meio da edicao", async (t) => {
    const { gestorA } = autores;
    const trocas: ReadonlyArray<readonly [string, () => readonly Escopo[], Json, number]> = [
      ["passou para B", () => [emB()], { name: "Não vale" }, 404],
      ["ganhou B", () => [emA(), emB()], { status: "inactive" }, 403],
      ["perdeu tudo", () => [], { name: "Não vale" }, 404],
      ["ganhou a empresa inteira", () => [TODA], { roles: ["operator"] }, 403],
      ["passou para B, tirando perfil", () => [emB()], { roles: ["operator"] }, 404],
    ];
    for (const [indice, [rotulo, novos, ato, status]] of trocas.entries()) {
      await t.test(rotulo, async () => {
        const { userId } = await conta(`corrida-${indice}`, ["operator", "viewer"], emA());
        const antes = [await gravada(userId), await perfisDe(userId)];
        const resposta = await trocaNoMeio(userId, () => chamar(gestorA, "PATCH", `/users/${userId}`, ato), async (tx) => {
          await tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: userId } });
          await gravarAlcance(tx, userId, novos());
        });
        assert.equal(resposta.status, status, resposta.texto);
        assert.deepEqual([await gravada(userId), await perfisDe(userId)], antes, "a edição não passa");
      });
    }

    await t.test("a equipe retirada enquanto o gestor reenvia o conjunto antigo não volta", async () => {
      const { userId } = await conta("corrida-equipe", ["operator"], emA(), naEquipe());
      const resposta = await trocaNoMeio(
        userId,
        () => chamar(gestorA, "PUT", `/users/${userId}/access-scope`, corpoDe(emA(), naEquipe())),
        (tx) => tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: userId, scope_type: "TEAM" } }),
      );
      assert.deepEqual([resposta.status, motivo(resposta)], [403, "scope_not_grantable"], resposta.texto);
      assert.deepEqual(await linhas(userId), chaves(emA()));
    });
  });

  test("T-12 administrador restrito nao apaga o proprio alcance e nao volta a empresa inteira", async (t) => {
    const { adminA } = autores;
    await t.test("chamada direta ao store", async () => {
      const { PrismaUserAccessScopeStore } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
      const store = new PrismaUserAccessScopeStore(h!.client);
      await semMudar("direto", () =>
        assert.rejects(
          store.replace({ tenantId: org, userId: adminA.userId, actorUserId: adminA.userId, actorRoles: ["tenant_admin"], scopes: [] }),
          (erro: Json) => erro.statusCode === 403 && erro.reason === "own_scope_forbidden",
        ),
      );
      assert.deepEqual(await linhas(adminA.userId), chaves(emA()), "segue restrito ao pátio A");
    });

    await t.test("o proprio id em maiusculas e a mesma pessoa: recusado e nada gravado", async () => {
      const { PrismaUserAccessScopeStore } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
      const store = new PrismaUserAccessScopeStore(h!.client);
      const maiusculo = adminA.userId.toUpperCase();
      assert.notEqual(maiusculo, adminA.userId);
      for (const [userId, actorUserId] of [[maiusculo, adminA.userId], [adminA.userId, maiusculo]] as const) {
        await semMudar("maiusculas no store", () =>
          assert.rejects(
            store.replace({ tenantId: org, userId, actorUserId, actorRoles: ["tenant_admin"], scopes: [] }),
            (erro: Json) => erro.statusCode === 403 && erro.reason === "own_scope_forbidden",
          ),
        );
      }
      const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
      await semMudar("maiusculas no updateUser", () =>
        assert.rejects(
          new PrismaCoreSaasStore(h!.client).updateUser({ tenantId: org, userId: maiusculo, status: "inactive", actorUserId: adminA.userId, actorRoles: ["tenant_admin"] }),
          (erro: Json) => erro.statusCode === 409 && erro.reason === "cannot_deactivate_self",
        ),
      );
      assert.deepEqual(await linhas(adminA.userId), chaves(emA()), "segue restrito ao pátio A");
    });

    await t.test("corrida: restringido no meio nao apaga o proprio patio", async () => {
      const alvo = await conta("admin-corrida", ["tenant_admin"]); // org-wide pelo fallback (sem alcance gravado)
      const sessaoAlvo = await entrou(alvo);
      const resposta = await trocaNoMeio(
        alvo.userId,
        () => chamar(sessaoAlvo, "PUT", `/users/${alvo.userId}/access-scope`, corpoDe()),
        async (tx) => {
          await tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: alvo.userId } });
          await gravarAlcance(tx, alvo.userId, [emA()]);
        },
      );
      assert.deepEqual([resposta.status, motivo(resposta)], [403, "own_scope_forbidden"], resposta.texto);
      assert.deepEqual(await linhas(alvo.userId), chaves(emA()), "segue restrito ao pátio A");
    });
  });

  test("T-13 dar e tirar liberacao confere o alcance dentro da transacao", async (t) => {
    const { adminA } = autores;
    const deB = contas.get("operadorB")!;
    const liberacaoDeB = await liberacaoExistente(deB.userId);
    const validade = new Date(Date.now() + 86_400_000).toISOString();

    await t.test("chamada direta ao servico", async () => {
      const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      ]);
      const servico = new PrismaCoreSaasService(new PrismaCoreSaasStore(h!.client), h!.client);
      const atorAdminA = { tenantId: org, userId: adminA.userId, roles: ["tenant_admin"], permissions: [] } as never;
      for (const permission of ["customers:read", "mobile:tow:intake"]) {
      await semMudar("dar fora do alcance", () =>
        assert.rejects(
          servico.upsertUserPermissionGrant({ tenantId: org, userId: deB.userId, permission, effect: "allow", reason: "motivo", expiresAt: new Date(validade) }, atorAdminA),
          (erro: Json) => erro.statusCode === 404 && erro.reason === "user_not_found",
        ),
      );
      }
      await semMudar("tirar fora do alcance", () =>
        assert.rejects(
          servico.revokeUserPermissionGrant(liberacaoDeB, org, atorAdminA, "motivo", deB.userId),
          (erro: Json) => erro.statusCode === 404 && erro.reason === "user_not_found",
        ),
      );
      await semMudar("liberacao inventada de pessoa fora do alcance", () =>
        assert.rejects(
          servico.revokeUserPermissionGrant(randomUUID(), org, atorAdminA, "motivo", deB.userId),
          (erro: Json) => erro.statusCode === 404 && erro.reason === "user_not_found",
        ),
      );
    });

    await t.test("restrito nao da nem tira liberacao de si mesmo: chamada direta", async () => {
      const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      ]);
      const servico = new PrismaCoreSaasService(new PrismaCoreSaasStore(h!.client), h!.client);
      const atorAdminA = { tenantId: org, userId: adminA.userId, roles: ["tenant_admin"], permissions: [] } as never;
      const recusa = (erro: Json) => erro.statusCode === 403 && erro.reason === "individual_grant_self_forbidden";
      const negacao = await negar(adminA.userId);
      for (const userId of [adminA.userId, adminA.userId.toUpperCase()]) {
        await semMudar("dar a si mesmo", () =>
          assert.rejects(
            servico.upsertUserPermissionGrant({ tenantId: org, userId, permission: "customers:read", effect: "allow", reason: "motivo", expiresAt: new Date(validade) }, atorAdminA),
            recusa,
          ),
        );
      }
      await semMudar("tirar a propria negacao", () =>
        assert.rejects(servico.revokeUserPermissionGrant(negacao, org, atorAdminA, "motivo", adminA.userId), recusa),
      );
      await admin.userPermissionGrant.delete({ where: { id: negacao } });
    });

    await t.test("corrida: restringido no meio nao da liberacao a si mesmo", async () => {
      const alvo = await conta("liberacao-de-si-post", ["tenant_admin"]); // empresa inteira pelo fallback
      const sessaoAlvo = await entrou(alvo);
      const nova = { permission: "customers:read", effect: "allow", reason: "motivo", expiresAt: validade };
      const resposta = await trocaNoMeio(
        alvo.userId,
        () => chamar(sessaoAlvo, "POST", `/users/${alvo.userId}/permission-grants`, nova),
        (tx) => gravarAlcance(tx, alvo.userId, [emA()]),
      );
      assert.deepEqual([resposta.status, motivo(resposta)], [403, "individual_grant_self_forbidden"], resposta.texto);
      assert.equal(await admin.userPermissionGrant.count({ where: { tenant_id: org, user_id: alvo.userId } }), 0, "nada foi gravado");
    });

    await t.test("corrida: restringido no meio nao tira a propria negacao", async () => {
      const alvo = await conta("liberacao-de-si-del", ["tenant_admin"]);
      const sessaoAlvo = await entrou(alvo);
      const negacao = await negar(alvo.userId);
      const resposta = await trocaNoMeio(
        alvo.userId,
        () => chamar(sessaoAlvo, "DELETE", `/users/${alvo.userId}/permission-grants/${negacao}`, { reason: "motivo" }),
        (tx) => gravarAlcance(tx, alvo.userId, [emA()]),
      );
      assert.deepEqual([resposta.status, motivo(resposta)], [403, "individual_grant_self_forbidden"], resposta.texto);
      assert.equal((await admin.userPermissionGrant.findUniqueOrThrow({ where: { id: negacao } })).revoked_at, null, "nada foi revogado");
    });

    await t.test("corrida: alvo passa para B no meio do POST", async () => {
      const alvo = await conta("liberacao-corrida-post", ["operator"], emA());
      const nova = { permission: "customers:read", effect: "allow", reason: "motivo", expiresAt: validade };
      const resposta = await trocaNoMeio(
        alvo.userId,
        () => chamar(autores.adminA, "POST", `/users/${alvo.userId}/permission-grants`, nova),
        async (tx) => {
          await tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: alvo.userId } });
          await gravarAlcance(tx, alvo.userId, [emB()]);
        },
      );
      assert.deepEqual([resposta.status, motivo(resposta)], [404, "user_not_found"], resposta.texto);
      assert.deepEqual(await linhas(alvo.userId), chaves(emB()));
    });

    await t.test("corrida: alvo passa para B no meio do DELETE", async () => {
      const alvo = await conta("liberacao-corrida-del", ["operator"], emA());
      const liberacao = await liberar(alvo.userId);
      const resposta = await trocaNoMeio(
        alvo.userId,
        () => chamar(autores.adminA, "DELETE", `/users/${alvo.userId}/permission-grants/${liberacao}`, { reason: "motivo" }),
        async (tx) => {
          await tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: alvo.userId } });
          await gravarAlcance(tx, alvo.userId, [emB()]);
        },
      );
      assert.deepEqual([resposta.status, motivo(resposta)], [404, "user_not_found"], resposta.texto);
      assert.equal((await admin.userPermissionGrant.findUniqueOrThrow({ where: { id: liberacao } })).revoked_at, null, "nada foi revogado");
    });
  });

  test("T-14 no Prisma a omissao do userId responde como a que nao existe, e 404 vem antes de 403", async (t) => {
    const deB = contas.get("operadorB")!;
    const liberacaoDeB = await liberacaoExistente(deB.userId);
    const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    ]);
    const servico = new PrismaCoreSaasService(new PrismaCoreSaasStore(h!.client), h!.client);

    await t.test("omissao do userId na revogacao", async () => {
      const ator = { tenantId: org, userId: autores.amplo.userId, roles: ["tenant_admin"], permissions: [] } as never;
      await semMudar("omissao", () =>
        assert.rejects(
          servico.revokeUserPermissionGrant(liberacaoDeB, org, ator),
          (erro: Json) => erro.statusCode === 404 && erro.reason === "grant_not_found",
        ),
      );
      assert.equal((await admin.userPermissionGrant.findUniqueOrThrow({ where: { id: liberacaoDeB } })).revoked_at, null, "a liberação segue ativa");
    });

    await t.test("fora da vista responde 404 antes de 403 no updateUser direto", async () => {
      const atorGestorA = { tenantId: org, userId: autores.gestorA.userId, roles: ["legacy_unit_manager"], permissions: [] } as never;
      await semMudar("fora da vista", () =>
        assert.rejects(
          servico.updateUser({ tenantId: org, userId: deB.userId, name: "Outro nome" }, atorGestorA),
          (erro: Json) => erro.statusCode === 404 && erro.reason === "user_not_found",
        ),
      );
    });
  });

  test("T-15 a organizacao nunca fica sem administrador ativo com a empresa inteira", async (t) => {
    const novoPatio = async (tenantId: string): Promise<string> =>
      (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId), name: `Pátio ${tag}`, address: "Rua Um" } })).id;
    const preparar = async (rotulo: string): Promise<{ tenantId: string; patio: string }> => {
      const orgNova = await novaOrganizacao(h!, rotulo, { roleKey: "viewer" });
      await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], orgNova.tenantId);
      return { tenantId: orgNova.tenantId, patio: await novoPatio(orgNova.tenantId) };
    };
    const reduzir = (quem: { readonly headers: Record<string, string> }, userId: string, patio: string) =>
      chamar({ headers: quem.headers }, "PUT", `/users/${userId}/access-scope`, { expected_scopes: [], scopes: [{ scope_type: "YARD", resource_id: patio }] });

    await t.test("o único administrador com a empresa inteira não se reduz a um pátio", async () => {
      const { tenantId, patio } = await preparar("unico-admin-t15");
      const adm = await administradorDe(h!, tenantId);
      const resposta = await reduzir(adm, adm.userId, patio);
      assert.deepEqual([resposta.status, motivo(resposta)], [409, "last_org_wide_admin"], resposta.texto);
      assert.match(resposta.corpo.error.message, /única que administra a empresa inteira/);
      assert.equal((await admin.userAccessScope.findMany({ where: { tenant_id: tenantId, user_id: adm.userId } })).length, 0, "nada foi gravado");
    });

    await t.test("dois administradores se reduzindo ao mesmo tempo: um passa, o outro recebe last_org_wide_admin", async () => {
      const { tenantId, patio } = await preparar("corrida-admins-t15");
      const a = await administradorDe(h!, tenantId, { senhaPropria: true });
      const b = await administradorDe(h!, tenantId, { senhaPropria: true });
      let pedidos: Promise<Resposta>[] = [];
      // As linhas das duas pessoas presas: os dois pedidos já estão dentro da transação quando a barreira solta.
      await admin.$transaction(async (tx: any) => {
        await tx.$queryRawUnsafe("SELECT id FROM users WHERE id = ANY($1::uuid[]) FOR NO KEY UPDATE", [a.userId, b.userId]);
        pedidos = [reduzir(a, a.userId, patio), reduzir(b, b.userId, patio)];
        await esperarEscritasNaTrava(pedidos, "FOR NO KEY UPDATE");
      }, { timeout: 180_000 });
      const respostas = await Promise.all(pedidos);
      assert.deepEqual(respostas.map((r) => `${r.status}:${motivo(r) ?? ""}`).sort(), ["200:", "409:last_org_wide_admin"], respostas.map((r) => r.texto).join(" | "));
      assert.equal(await admin.userAccessScope.count({ where: { tenant_id: tenantId, user_id: { in: [a.userId, b.userId] } } }), 1, "só uma redução foi gravada");
    });

    await t.test("dois administradores: o primeiro se reduz, o segundo (agora o único) não", async () => {
      const { tenantId, patio } = await preparar("dois-admins-t15");
      const a = await administradorDe(h!, tenantId, { senhaPropria: true });
      const b = await administradorDe(h!, tenantId, { senhaPropria: true });
      assert.equal((await reduzir(a, a.userId, patio)).status, 200, "o primeiro reduz; o outro ainda administra a empresa inteira");
      const resposta = await reduzir(b, b.userId, patio);
      assert.deepEqual([resposta.status, motivo(resposta)], [409, "last_org_wide_admin"], resposta.texto);
    });
  });

  test("troca de e-mail respeita o alcance do gestor de pátio", async () => {
    const dentro = await conta(`email-dentro-${tag}`, ["legacy_yard_operator"], emA());
    const fora = await conta(`email-fora-${tag}`, ["legacy_yard_operator"], emB());
    const email = `troca-${tag}@example.test`;
    const recusada = await chamar(autores.gestorA, "POST", `/users/${fora.userId}/email-change`, { email });
    assert.equal(recusada.status, 404, recusada.texto);
    const linhas = await admin.$queryRawUnsafe("SELECT count(*)::int AS total FROM user_email_changes WHERE tenant_id = $1::uuid AND user_id = $2::uuid", org, fora.userId) as Array<{ total: number }>;
    assert.equal(linhas[0]!.total, 0);
    const aceita = await chamar(autores.gestorA, "POST", `/users/${dentro.userId}/email-change`, { email });
    assert.equal(aceita.status, 202, aceita.texto);
  });

  test("T-PATIO-ADMIN-GET: segundo administrador legado consulta pátio fora da filial cadastral", async () => {
    const outraFilial = await admin.branch.create({
      data: { tenant_id: org, name: `Outra filial ${tag}`, code: `G${tag}`, kind: "FILIAL" },
    });
    const fora = await admin.yard.create({
      data: { tenant_id: org, branch_id: outraFilial.id, name: `Pátio de outra filial ${tag}`, address: "Rua Quatro" },
    });
    const legado = await conta("admin-legado-patios", ["tenant_admin"]);
    await admin.user.update({ where: { id: legado.userId, tenant_id: org }, data: { branch_id: filial } });
    assert.deepEqual(await linhas(legado.userId), []);
    const sessaoLegada = await entrou(legado);

    const listaLegada = await chamar(sessaoLegada, "GET", "/yards");
    const detalheLegado = await chamar(sessaoLegada, "GET", `/yards/${fora.id}`);
    assert.equal(listaLegada.status, 200, listaLegada.texto);
    assert.deepEqual(
      [(listaLegada.corpo.items as Json[]).some(({ id }) => id === fora.id), detalheLegado.status],
      [true, 200],
    );
    assert.equal(detalheLegado.corpo.data.id, fora.id);

    const escrita = await chamar(sessaoLegada, "PATCH", `/yards/${fora.id}`, { name: "Alteração fora da filial" });
    assert.equal(escrita.status, 404, escrita.texto);
    const apos = await chamar(sessaoLegada, "GET", `/yards/${fora.id}`);
    assert.equal(apos.corpo.data.name, fora.name);

    await gravarAlcance(admin, legado.userId, [{ tipo: "BRANCH", id: outraFilial.id }]);
    for (const [restrito, permitido, excluido] of [[autores.adminA, patioA, fora.id], [sessaoLegada, fora.id, patioA]] as const) {
      const lista = await chamar(restrito, "GET", "/yards");
      assert.equal(lista.status, 200, lista.texto);
      assert.deepEqual((lista.corpo.items as Json[]).map(({ id }) => id), [permitido]);
      const detalhe = await chamar(restrito, "GET", `/yards/${permitido}`);
      assert.equal(detalhe.status, 200, detalhe.texto);
      assert.equal(detalhe.corpo.data.id, permitido);
      const negado = await chamar(restrito, "GET", `/yards/${excluido}`);
      const ausente = await chamar(restrito, "GET", `/yards/${randomUUID()}`);
      assert.equal(negado.status, 404, negado.texto);
      assert.equal(ausente.status, 404, ausente.texto);
      assert.deepEqual(negado.corpo, ausente.corpo);
    }
  });
}
