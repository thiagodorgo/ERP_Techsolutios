import assert from "node:assert/strict";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01a (§9.2 do plano) — o app do guincho passa a decidir o canal e as telas pelo perfil DO
// BANCO, e não pelo que o token carrega: é o que faz o ajuste de perfil por organização
// (D-MIG-M11-PERFIS) e a negação individual vigente (B-LEG-M04-02a) valerem no app como já valem na
// web (item 046 da paridade).
//
//   PT-0   o app roda sob papel efêmero NOSUPERUSER NOBYPASSRLS, com a postura ASSERIDA por execução;
//   T-A6a  negação individual vigente de `mobile:tow:access` fecha o canal e esvazia as telas;
//   T-A6b  negação de `screen:mobile.towInspection` tira só aquela tela;
//   T-A6c  negação VENCIDA não tira nada (a negação tem de estar vigente);
//   T-A6d  a negação de uma organização não vale na outra, com o mesmo e-mail nos dois lados;
//   T-A7   negação de AÇÃO vale no app como na web: `field_location:send` negado → 403
//          `permission_required` na telemetria, com 0 linha nova gravada (contagem em
//          `telemetry_events` antes/depois — a tabela que `createDefaultTelemetryService` grava);
//   T-A8b  organização suspensa → 401 `session_inactive` no bootstrap, com o MESMO token.
//
// Arnês: `tests/helpers/users-seg-desativado-sessao.ts` — app REAL (`createApp`), Prisma GLOBAL ligado
// ao papel efêmero e LOGIN de verdade, logo o token carrega `sid` e a conferência de sessão viva é a
// real (a mesma âncora da mutação M-12). Semeadura e limpeza pela conexão administrativa do arnês.
// Nada depende de seed (o job `backend` da CI não seeda): as chaves do catálogo nascem por
// `ensurePermission` e o papel da organização é criado pela fixture. Nenhuma escrita literal de
// catálogo neste arquivo — o papel de conexão vem só do arnês, portanto ele NÃO entra em
// `tests/db-catalog-write-guard.test.ts`.
//
// Vermelho-controle medido na `origin/main` f02b6c89b (diário do dev): o bootstrap não devolve o bloco
// `access` e o roteador móvel não consulta o banco, logo PT-0 passa e T-A6a–d e T-A7 caem no assert de
// `access` ausente. T-A8b é REGRESSÃO (verde na main, provada por `users-seg-desativado-portao-db`);
// quem mostra que ela morde é a mutação M-12 do §10.1.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const VERSAO_ACCESS = "2026-12-05.m10-01";
const CHAVE_CANAL = "mobile:tow:access";
const CHAVES_DO_APP = [
  CHAVE_CANAL,
  "screen:mobile.workOrders",
  "screen:mobile.towExecution",
  "screen:mobile.towInspection",
] as const;
const CHAVE_TELA_VISTORIA = "screen:mobile.towInspection";
const CHAVE_TELEMETRIA = "field_location:send";
const MOTIVO_SEM_CANAL = "profile_without_tow_app";

// Forma EXATA do §4.1(3) do plano — literais independentes do produto (não são lidas do módulo novo).
// B-LEG-M10-01p (parte A): o canal liberado sem vínculo ativo publica reason `tow_driver_not_linked` e `tow: null`.
const ACESSO_LIBERADO = {
  version: VERSAO_ACCESS,
  channel: {
    tow_app: { allowed: true, reason: "tow_driver_not_linked" },
    mobile_app: { allowed: true, reason: null },
  },
  home: "mobile.workOrders",
  screens: ["mobile.workOrders", "mobile.towExecution", "mobile.towInspection"],
  tow: null,
  yard: { enabled: false, reason: "profile_without_yard_operation", yards: [] },
};
const ACESSO_NEGADO = {
  version: VERSAO_ACCESS,
  channel: {
    tow_app: { allowed: false, reason: MOTIVO_SEM_CANAL },
    mobile_app: { allowed: false, reason: "web_only" },
  },
  home: null,
  screens: [],
  tow: null,
  yard: { enabled: false, reason: "profile_without_yard_operation", yards: [] },
};

type AcessoDto = {
  readonly version: string;
  readonly channel: { readonly tow_app: { readonly allowed: boolean; readonly reason: string | null } };
  readonly home: string | null;
  readonly screens: readonly string[];
  readonly tow: null;
};

type BootstrapLido = {
  readonly access: AcessoDto;
  readonly permissions: readonly string[];
};

if (!connectionString) {
  test("B-LEG-M10-01a · acesso do app pelo perfil do BANCO exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;

  const harness = (): Promise<SessaoRealHarness> =>
    (harnessPromise ??= (async () => {
      const h = await montarSessaoReal(connectionString);

      try {
        const { env } = await import("../src/config/env.js");

        assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "PT-0: a suíte roda em prisma, nunca em memória");
        assert.equal((await import("../src/database/prisma.js")).prisma, h.client, "PT-0: o portão e o app usam o papel efêmero");
      } catch (error) {
        // Arnês que falhou desmonta antes de propagar, para o processo não ficar preso no servidor aberto.
        await desmontarSessaoReal(h);
        throw error;
      }

      return h;
    })());

  after(async () => {
    if (harnessPromise) {
      const h = await harnessPromise.catch(() => undefined);

      if (h) {
        await desmontarSessaoReal(h);
      }
    }
  });

  type Guincheiro = {
    readonly tenantId: string;
    readonly userId: string;
    readonly email: string;
    readonly password: string;
    readonly token: string;
    readonly sessionId: string;
  };

  // Guincheiro REAL: organização própria, papel `field_technician` DA ORGANIZAÇÃO com as quatro chaves
  // do bloco mais a da telemetria concedidas NO BANCO, credencial local e login de verdade.
  async function guincheiro(h: SessaoRealHarness, tag: string, email?: string): Promise<Guincheiro> {
    const org = await novaOrganizacao(h, tag, {
      roleKey: "field_technician",
      ...(email ? { email } : {}),
    });

    // O portão de módulo (B-SAN3-18) recusa com 403 `module_not_enabled` a organização que não contratou o
    // módulo: `POST /api/v1/mobile/telemetry` é classe MÓDULO {telemetry} (route-modules.ts:194). A
    // organização de teste tem "de tudo", como nos moldes (tests/helpers/san3-18-modulos.ts).
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });

    for (const key of [...CHAVES_DO_APP, CHAVE_TELEMETRIA]) {
      const permission = await ensurePermission(h.admin, key);

      await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    }

    const sessao = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });

    return {
      tenantId: org.tenantId,
      userId: org.userId,
      email: org.email,
      password: org.password,
      token: sessao.accessToken,
      sessionId: sessao.sessionId,
    };
  }

  // Negação individual (B-LEG-M04-02a) gravada como o cadastro a grava: mesma organização, mesmo usuário.
  async function negar(
    h: SessaoRealHarness,
    alvo: { readonly tenantId: string; readonly userId: string },
    key: string,
    janela: { readonly startsAt?: Date; readonly expiresAt?: Date | null } = {},
  ): Promise<void> {
    const { withTenantRls } = await import("../src/database/rls.js");
    const permission = await ensurePermission(h.admin, key);

    await withTenantRls(h.admin, alvo.tenantId, (tx) =>
      tx.userPermissionGrant.create({
        data: {
          tenant_id: alvo.tenantId,
          user_id: alvo.userId,
          permission_id: permission.id,
          effect: "deny",
          reason: "B-LEG-M10-01a negação individual",
          starts_at: janela.startsAt ?? new Date(),
          expires_at: janela.expiresAt ?? null,
          created_by: alvo.userId,
          updated_by: alvo.userId,
        },
      }),
    );
  }

  const chamarBootstrap = (h: SessaoRealHarness, token: string) =>
    requestJson(h.baseUrl, "/api/v1/mobile/bootstrap", { headers: portador(token) });

  // O bootstrap tem de ser 200 e trazer o bloco `access`: é a propriedade do bloco, asserida em todo caso.
  async function lerBootstrap(h: SessaoRealHarness, token: string, rotulo: string): Promise<BootstrapLido> {
    const resposta = await chamarBootstrap(h, token);

    assert.equal(resposta.status, 200, `${rotulo}: bootstrap → ${resposta.status} ${JSON.stringify(resposta.body).slice(0, 240)}`);

    const data = resposta.body.data as { access?: unknown; permissions?: readonly string[] } | undefined;

    assert.ok(data && typeof data === "object", `${rotulo}: bootstrap sem o corpo data`);
    assert.notEqual(data.access, undefined, `${rotulo}: o bootstrap não devolve o bloco access`);

    return { access: data.access as AcessoDto, permissions: data.permissions ?? [] };
  }

  const chamarTelemetria = (h: SessaoRealHarness, token: string) =>
    requestJson(h.baseUrl, "/api/v1/mobile/telemetry", {
      method: "POST",
      headers: portador(token),
      body: { client_batch_id: `m10-01a-${Date.now()}`, events: [] },
    });

  async function contarTelemetria(h: SessaoRealHarness, tenantId: string): Promise<number> {
    const [row] = await h.admin.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM telemetry_events WHERE tenant_id = ${tenantId}::uuid
    `;

    return Number(row?.n ?? -1);
  }

  test("PT-0 — postura do papel do app: NOSUPERUSER e NOBYPASSRLS, asseridos por execução", async () => {
    const h = await harness();
    const postura = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;

    assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }], "o papel do app não pode ser superusuário nem atravessar a RLS");
  });

  test("T-A6a — negação individual vigente de mobile:tow:access fecha o canal e esvazia as telas", async () => {
    const h = await harness();
    const g = await guincheiro(h, "a6a");

    const antes = await lerBootstrap(h, g.token, "T-A6a controle");
    const chavesDoAppNoPerfil = antes.permissions.filter(
      (key) => key.startsWith("mobile:") || key.startsWith("screen:mobile."),
    );

    assert.deepEqual(
      chavesDoAppNoPerfil,
      [...CHAVES_DO_APP].sort(),
      "T-A6a controle: as quatro chaves concedidas no papel do banco têm de estar nas permissões efetivas do ator",
    );
    assert.deepEqual(antes.access, ACESSO_LIBERADO, "T-A6a controle: o perfil do banco dá o canal e as três telas, na ordem do registro");
    assert.equal(antes.permissions.includes(CHAVE_CANAL), true, "T-A6a controle: a chave está nas permissões efetivas");

    await negar(h, g, CHAVE_CANAL);

    const depois = await lerBootstrap(h, g.token, "T-A6a negado");

    assert.deepEqual(depois.access, ACESSO_NEGADO, "T-A6a: a negação vigente fecha o canal e, sem canal, não há tela");
    assert.equal(depois.permissions.includes(CHAVE_CANAL), false, "T-A6a: a chave some das permissões efetivas");
  });

  test("T-A6b — negação de screen:mobile.towInspection tira só aquela tela e mantém o canal", async () => {
    const h = await harness();
    const g = await guincheiro(h, "a6b");

    await negar(h, g, CHAVE_TELA_VISTORIA);

    const resposta = await lerBootstrap(h, g.token, "T-A6b");

    assert.equal(resposta.access.channel.tow_app.allowed, true, "T-A6b: o canal segue aberto (só a tela foi negada)");
    assert.deepEqual(resposta.access.screens, ["mobile.workOrders", "mobile.towExecution"], "T-A6b: só a tela negada sai da lista");
    assert.equal(resposta.access.home, "mobile.workOrders", "T-A6b: a tela inicial não foi negada, o home continua");
    assert.equal(resposta.permissions.includes(CHAVE_TELA_VISTORIA), false, "T-A6b: a chave some das permissões efetivas");
  });

  test("T-A6c — negação VENCIDA não tira nada (a negação tem de estar vigente)", async () => {
    const h = await harness();
    const g = await guincheiro(h, "a6c");

    await negar(h, g, CHAVE_CANAL, {
      startsAt: new Date(Date.now() - 120_000),
      expiresAt: new Date(Date.now() - 60_000),
    });

    const resposta = await lerBootstrap(h, g.token, "T-A6c");

    assert.deepEqual(resposta.access, ACESSO_LIBERADO, "T-A6c: negação vencida não fecha o canal");
  });

  test("T-A6d — a negação de uma organização não vale na outra (mesmo e-mail nos dois lados)", async () => {
    const h = await harness();
    const email = `m10-01a-a6d-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
    const orgA = await guincheiro(h, "a6d-a", email);
    const orgB = await guincheiro(h, "a6d-b", email);

    assert.notEqual(orgA.tenantId, orgB.tenantId, "fixture: duas organizações distintas");
    assert.notEqual(orgA.userId, orgB.userId, "fixture: dois usuários distintos");
    assert.notEqual(orgA.sessionId, orgB.sessionId, "fixture: duas sessões distintas");

    await negar(h, orgB, CHAVE_CANAL);

    const respostaA = await lerBootstrap(h, orgA.token, "T-A6d organização A");
    const respostaB = await lerBootstrap(h, orgB.token, "T-A6d organização B");

    assert.deepEqual(respostaA.access, ACESSO_LIBERADO, "T-A6d: a negação de B não vaza para A");
    assert.deepEqual(respostaB.access, ACESSO_NEGADO, "T-A6d: a negação vale em B");
  });

  test("T-A7 — negação de field_location:send recusa a telemetria do app com 403 permission_required e 0 linha gravada", async () => {
    const h = await harness();
    const g = await guincheiro(h, "a7");

    const controle = await chamarTelemetria(h, g.token);

    assert.notEqual(controle.status, 403, `T-A7 controle: sem negação a rota não é 403 → ${controle.status} ${JSON.stringify(controle.body).slice(0, 240)}`);
    assert.notEqual(controle.body.error?.reason, "permission_required", "T-A7 controle: a recusa não vem de permissão");

    const antes = await contarTelemetria(h, g.tenantId);

    await negar(h, g, CHAVE_TELEMETRIA);

    const negado = await chamarTelemetria(h, g.token);
    const depois = await contarTelemetria(h, g.tenantId);

    assert.equal(negado.status, 403, `T-A7: a negação individual vale no app → ${negado.status} ${JSON.stringify(negado.body).slice(0, 240)}`);
    assert.equal(negado.body.error?.code, "FORBIDDEN", "T-A7: código da recusa");
    assert.equal(negado.body.error?.reason, "permission_required", "T-A7: motivo da recusa");
    assert.equal(depois, antes, "T-A7: nenhuma linha nova de telemetria no caso negado");
  });

  test("T-A8b — organização suspensa corta o bootstrap do app com 401 session_inactive, sessão sem revogação", async () => {
    const h = await harness();
    const g = await guincheiro(h, "a8b");

    const vivo = await chamarBootstrap(h, g.token);

    assert.equal(vivo.status, 200, `T-A8b controle: organização ativa usa o app → ${JSON.stringify(vivo.body).slice(0, 240)}`);

    try {
      await h.admin.tenant.update({ where: { id: g.tenantId }, data: { status: "inactive" } });

      const suspenso = await chamarBootstrap(h, g.token);
      const sessaoViva = await h.admin.authSession.count({ where: { id: g.sessionId, revoked_at: null } });

      assert.equal(sessaoViva, 1, "T-A8b fixture: a sessão segue sem revogação — só o status da organização mudou");
      assert.equal(suspenso.status, 401, `T-A8b: organização suspensa corta o app → ${JSON.stringify(suspenso.body).slice(0, 240)}`);
      assert.equal(suspenso.body.error?.code, "INVALID_TOKEN", "T-A8b: código da recusa");
      assert.equal(suspenso.body.error?.reason, "session_inactive", "T-A8b: motivo da recusa");
    } finally {
      await h.admin.tenant.update({ where: { id: g.tenantId }, data: { status: "active" } });
    }
  });
}