import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

// Fixa a persistência em memória ANTES de qualquer import de módulo do app: `config/env.ts` congela o
// snapshot de env no 1º import (mesmo padrão de tests/mobile-backend-contracts.test.ts).
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

// O registro de caminhos tem de ser instalado ANTES de qualquer app nascer (tests/helpers/route-walk.ts).
import { instalarRegistroDeCaminhos, percorrerApp, preencherParametros } from "./helpers/route-walk.js";

instalarRegistroDeCaminhos();

import { env } from "../src/config/env.js";
import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { abrirArnesDoGate, TODOS_OS_MODULOS, type ArnesDoGate } from "./helpers/san3-18-gate.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01a (§9.1 do plano) — o app passa a saber, PELO SERVIDOR, se o usuário pode usar o app do
// guincho e quais telas do app ele abre. Itens de paridade 001, 023, 025, 046 (PAR/par-app-campo.csv).
//
// O que cada caso nomeia:
//   T-A1a/b  o bloco `access` do bootstrap: forma EXATA do §4.1(3) para quem tem o canal e para quem não tem;
//   T-A1c/d  `buildMobileAccess` é fail-closed: sem canal não há tela; sem a tela inicial não há `home`;
//   T-A1e    §2.8 — allowlist de chaves do bloco novo (nada além de version/channel/home/screens);
//   T-A1f    o contrato NÃO mudou: mesmas chaves de topo e mesma versão `2026-06-14.b098a` (L-2);
//   T-A2     registro × catálogo nos dois sentidos, e as telas do app FORA do catálogo de telas da web;
//   T-A3     quem recebe as 4 chaves, derivado de ROLE_PERMISSIONS (nunca lista escrita à mão);
//   T-A4a/b  identidade: token do ERP não abre o portal do órgão e sessão do portal não abre o app (item 023);
//   T-A5     nenhuma rota de criação responde 2xx sem ator, no ERP e no portal (item 025 — sem autocadastro).
//
// Vermelho-controle medido na origin/main f02b6c89b (diário do dev): T-A1a/b/e sem `access` na resposta;
// T-A1c/d e T-A2 sem o módulo `mobile-access.ts`; T-A3 sem as 4 chaves no catálogo. T-A4a/b e T-A5 são
// REGRESSÃO (verdes na main) — quem prova que mordem são os controles positivos e a mutação M-13 (§10.1).
// -----------------------------------------------------------------------------------------------

const VERSAO_ACCESS = "2026-12-05.m10-01";
const VERSAO_CONTRATO = "2026-06-14.b098a";
const CHAVE_CANAL = "mobile:tow:access";
const CHAVES_NOVAS = [
  CHAVE_CANAL,
  "screen:mobile.workOrders",
  "screen:mobile.towExecution",
  "screen:mobile.towInspection",
] as const;
const PAPEIS_COM_CANAL = ["field_technician", "technician"] as const;
const PAPEIS_SEM_CANAL = ["finance", "manager", "auditor", "legacy_yard_operator"] as const;
const PAPEIS_QUE_RECEBEM = ["super_admin", "platform_admin", "tenant_admin", "field_technician", "technician"];

// Forma EXATA do §4.1(3) do plano — literais independentes do produto (não são lidos do módulo novo).
// Emenda 3/B-LEG-M10-01p (parte A): o canal liberado SEM vínculo ativo de guincheiro agora publica
// `reason: "tow_driver_not_linked"` e `tow: null` (o resolvedor de `access.tow` roda em todo bootstrap).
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
    tow_app: { allowed: false, reason: "profile_without_tow_app" },
    mobile_app: { allowed: false, reason: "web_only" },
  },
  home: null,
  screens: [],
  tow: null,
  yard: { enabled: false, reason: "profile_without_yard_operation", yards: [] },
};

// Chaves de topo do bootstrap na main (T-A1f): o bloco novo é ADITIVO (L-2).
const CHAVES_DE_TOPO_DO_BOOTSTRAP = [
  "contract",
  "mobile_app",
  "cache",
  "tenant",
  "available_tenants",
  "user",
  "roles",
  "permissions",
  "modules",
  "feature_flags",
  "navigation",
  "mobile_policy",
  "catalogs",
  "expenseCategories",
  "serverTime",
  "sync",
];

let arnes: ArnesDoGate;

async function bootstrap(papel: string): Promise<{ status: number; reason: string; data: any }> {
  const organizacao = arnes.criarOrganizacao(TODOS_OS_MODULOS, `M10-01a ${papel}`);
  const usuario = arnes.criarUsuario(organizacao.id, [papel]);
  const token = await arnes.token({
    tenantId: organizacao.id,
    userId: usuario.id,
    email: usuario.email,
    roles: [papel],
  });
  const resposta = await arnes.chamar("GET", "/api/v1/mobile/bootstrap", { token });

  return { status: resposta.status, reason: resposta.reason, data: resposta.body?.data };
}

before(async () => {
  arnes = await abrirArnesDoGate();
});

after(async () => {
  await arnes?.fechar();
});

test("T-A1a — guincheiro (field_technician e technician) recebe o bloco access na forma exata do §4.1(3)", async () => {
  for (const papel of PAPEIS_COM_CANAL) {
    const resposta = await bootstrap(papel);

    assert.equal(resposta.status, 200, `${papel}: bootstrap → ${resposta.status} ${resposta.reason}`);
    assert.deepEqual(resposta.data.access, ACESSO_LIBERADO, `${papel}: bloco access divergente`);
  }
});

test("T-A1b — papel sem canal recebe 200 com allowed:false, reason estável, home null e screens vazio", async () => {
  for (const papel of PAPEIS_SEM_CANAL) {
    const resposta = await bootstrap(papel);

    assert.equal(resposta.status, 200, `${papel}: o canal é informativo no 01a (L-1) → ${resposta.status} ${resposta.reason}`);
    const expected = ["manager", "legacy_yard_operator"].includes(papel)
      ? { ...ACESSO_NEGADO, yard: { enabled: false, reason: "yard_not_linked", yards: [] } }
      : ACESSO_NEGADO;
    assert.deepEqual(resposta.data.access, expected, `${papel}: bloco access divergente`);
  }
});

test("T-A1c — buildMobileAccess é fail-closed: sem o canal não há tela nenhuma", async () => {
  const { buildMobileAccess } = await import("../src/modules/mobile/mobile-access.js");

  assert.deepEqual(
    buildMobileAccess([CHAVE_CANAL, "screen:mobile.workOrders"]).screens,
    ["mobile.workOrders"],
    "interseção canal × chave de tela",
  );
  assert.deepEqual(
    buildMobileAccess([
      "screen:mobile.workOrders",
      "screen:mobile.towExecution",
      "screen:mobile.towInspection",
    ]).screens,
    [],
    "as 3 chaves de tela sem o canal não abrem tela nenhuma",
  );
});

test("T-A1d — sem a tela inicial não há home, mas as outras telas continuam valendo", async () => {
  const { buildMobileAccess } = await import("../src/modules/mobile/mobile-access.js");

  const access = buildMobileAccess([CHAVE_CANAL, "screen:mobile.towExecution"]);

  assert.equal(access.home, null);
  assert.deepEqual(access.screens, ["mobile.towExecution"]);
});

test("T-A1e — §2.8: allowlist de chaves do bloco access (version, channel, home, screens, tow, yard)", async () => {
  const resposta = await bootstrap("field_technician");

  assert.equal(resposta.status, 200);
  const access = resposta.data.access;

  assert.notEqual(access, undefined, "o bloco access existe");
  assert.deepEqual(Object.keys(access).sort(), ["channel", "home", "screens", "tow", "version", "yard"]);
  assert.deepEqual(Object.keys(access.yard).sort(), ["enabled", "reason", "yards"]);
  assert.deepEqual(Object.keys(access.channel), ["tow_app", "mobile_app"]);
  assert.deepEqual(Object.keys(access.channel.mobile_app).sort(), ["allowed", "reason"]);
  assert.deepEqual(Object.keys(access.channel.tow_app).sort(), ["allowed", "reason"]);
  assert.equal(access.version, VERSAO_ACCESS);
  const serializado = JSON.stringify(access).toLowerCase();
  for (const vetado of ["token", "secret", "password", "tenant_id", "authorization", "jwt"]) {
    assert.equal(serializado.includes(vetado), false, `§2.8: o bloco access não pode trazer "${vetado}"`);
  }
});

test("T-A1f — contrato preservado (L-2): mesmas chaves de topo e mesma versão 2026-06-14.b098a", async () => {
  const resposta = await bootstrap("field_technician");

  assert.equal(resposta.status, 200);
  const semAccess = Object.keys(resposta.data).filter((chave) => chave !== "access").sort();

  assert.deepEqual(semAccess, [...CHAVES_DE_TOPO_DO_BOOTSTRAP].sort(), "o bloco novo é aditivo");
  assert.equal(resposta.data.contract.version, VERSAO_CONTRATO, "a versão do contrato não muda");
  assert.equal(resposta.data.mobile_app.bootstrap_contract_version, VERSAO_CONTRATO);
});

test("T-A2 — registro × catálogo nos dois sentidos, e as telas do app fora do catálogo da web", async () => {
  const { MOBILE_HOME_SCREEN, MOBILE_SCREEN_ACCESS, MOBILE_TOW_APP_PERMISSION } = await import(
    "../src/modules/mobile/mobile-access.js"
  );
  const catalogo = new Set<string>(PERMISSION_CATALOG);

  assert.equal(MOBILE_TOW_APP_PERMISSION, CHAVE_CANAL);
  assert.ok(catalogo.has(MOBILE_TOW_APP_PERMISSION), "a chave do canal está no catálogo");
  assert.deepEqual(
    MOBILE_SCREEN_ACCESS.map((tela: { id: string }) => tela.id),
    ["mobile.workOrders", "mobile.towExecution", "mobile.towInspection"],
    "ordem do registro = ordem asserida no bootstrap",
  );
  assert.equal(MOBILE_HOME_SCREEN, "mobile.workOrders");
  const dartSession = readFileSync(
    new URL("../mobile/flutter_app/lib/core/bootstrap/bootstrap_session.dart", import.meta.url),
    "utf8",
  );
  const dartEnum = dartSession.match(/enum MobileScreen\s*\{([^;]+);/)?.[1] ?? "";
  const idsFlutter = [...dartEnum.matchAll(/\('([^']+)'\)/g)].map(([, id]) => id);
  assert.deepEqual(
    idsFlutter,
    MOBILE_SCREEN_ACCESS.map(({ id }) => id),
    "T-08: o catálogo consumido pelo Flutter tem os mesmos IDs do bootstrap",
  );

  for (const tela of MOBILE_SCREEN_ACCESS) {
    assert.equal(tela.permission, `screen:${tela.id}`, "formato da chave de tela = o do catálogo da main");
    assert.ok(catalogo.has(tela.permission), `${tela.permission} está no catálogo`);
  }

  const doCatalogo = [...catalogo].filter((chave) => chave.startsWith("screen:mobile."));
  assert.deepEqual(
    doCatalogo.sort(),
    MOBILE_SCREEN_ACCESS.map((tela: { permission: string }) => tela.permission).sort(),
    "toda chave screen:mobile. do catálogo está no registro (nenhuma tela órfã)",
  );

  const telasDaWeb = new Set(SCREEN_ACCESS_CATALOG.map((tela) => tela.permission));
  for (const tela of MOBILE_SCREEN_ACCESS) {
    assert.equal(telasDaWeb.has(tela.permission), false, "as telas do app NÃO entram no catálogo da web (§5.3)");
  }
  assert.equal(SCREEN_ACCESS_CATALOG.some((tela) => tela.id.startsWith("mobile.")), false);
});

test("T-A3 — quem recebe as 4 chaves, derivado de ROLE_PERMISSIONS (conjunto exato, 1 ocorrência no catálogo)", async () => {
  for (const chave of CHAVES_NOVAS) {
    const ocorrencias = (PERMISSION_CATALOG as readonly string[]).filter((item) => item === chave).length;

    assert.equal(ocorrencias, 1, `${chave} aparece ${ocorrencias} vezes no PERMISSION_CATALOG`);

    const papeis = Object.entries(ROLE_PERMISSIONS)
      .filter(([, permissoes]) => (permissoes as readonly string[]).includes(chave))
      .map(([papel]) => papel)
      .sort();

    assert.deepEqual(papeis, [...PAPEIS_QUE_RECEBEM].sort(), `conjunto de papéis de ${chave}`);
  }

  for (const papel of Object.keys(ROLE_PERMISSIONS)) {
    if (PAPEIS_QUE_RECEBEM.includes(papel)) continue;
    for (const chave of CHAVES_NOVAS) {
      assert.equal(
        (ROLE_PERMISSIONS[papel as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes(chave),
        false,
        `${papel} não pode receber ${chave} (o app é só do guincheiro — D-DONO-1611-APP-SO-GUINCHO)`,
      );
    }
  }
});

test("T-A4a — token do ERP não abre o portal do órgão (401 igual ao de token ausente)", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const organizacao = arnes.criarOrganizacao(TODOS_OS_MODULOS, "M10-01a portal");
  const administrador = arnes.criarUsuario(organizacao.id, ["tenant_admin"]);
  const tokenErp = await arnes.token({
    tenantId: organizacao.id,
    userId: administrador.id,
    email: administrador.email,
    roles: ["tenant_admin"],
  });
  // Controle positivo (Emenda 1, E-2): uma credencial REAL do portal, lida pelo serviço default em modo
  // memória, com a sessão assinada pelo próprio portal — a mesma rota tem de responder diferente de 401.
  const { getMemoryAuthorityCredentialRepository } = await import(
    "../src/modules/authority/authority-credential.repository.js"
  );
  const credencial = await getMemoryAuthorityCredentialRepository().create({
    tenantId: env.PORTAL_TENANT_ID,
    authorityName: "Orgao Municipal de Transito",
    username: "orgao.m1001a",
    passwordHash: "hash-opaco-usado-apenas-pelo-controle-positivo",
    createdBy: null,
  });
  const sessaoPortal = await signAuthoritySession(
    { credentialId: credencial.id },
    { secret: env.PORTAL_AUTHORITY_SESSION_SECRET },
  );
  const { base, server } = await subir(createPortalApp());

  try {
    const semToken = await chamarPortal(base, "/portal/v1/authority/approvals");
    const comTokenErp = await chamarPortal(base, "/portal/v1/authority/approvals", tokenErp);
    const comSessaoPortal = await chamarPortal(base, "/portal/v1/authority/approvals", sessaoPortal);

    assert.equal(semToken.status, 401, "sem token o portal recusa");
    assert.equal(comTokenErp.status, 401, "token do ERP não abre o portal");
    assert.deepEqual(comTokenErp.body, semToken.body, "a recusa é uniforme (não revela por que caiu)");
    // Controle positivo (Emenda 1, E-2): a mesma rota com a sessão do portal NÃO dá 401 — o teste não é vazio.
    assert.notEqual(comSessaoPortal.status, 401, "a sessão do portal é aceita pela verificação do portal");
  } finally {
    await fechar(server);
  }
});

test("T-A4b — sessão do portal não abre o bootstrap do app (401 nos dois sentidos)", async () => {
  const sessaoPortal = await signAuthoritySession(
    { credentialId: randomUUID() },
    { secret: env.PORTAL_AUTHORITY_SESSION_SECRET },
  );
  const resposta = await arnes.chamar("GET", "/api/v1/mobile/bootstrap", {
    headers: { authorization: `Bearer ${sessaoPortal}` },
  });

  assert.equal(resposta.status, 401, `sessão do portal no app → ${resposta.status} ${resposta.reason}`);
});

test("T-A5 — nenhuma rota de criação responde 2xx sem ator (item 025: sem autocadastro), no ERP e no portal", async () => {
  const [{ createApp }, { createPortalApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/portal-app.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const erp = await subir(createApp(new MemoryCoreSaasAdapter(core)));
  const portal = await subir(createPortalApp());

  // Lista FECHADA de públicas, cada uma com o motivo (plano §9.1, T-A5).
  const PUBLICAS_PERMITIDAS = new Map<string, string>([
    ["/api/v1/auth/invitations/accept", "o convite É o token de uso único: não há ator antes de aceitá-lo"],
    ["/api/v1/auth/password-recovery/request", "recuperação de senha: o e-mail é o identificador, não há sessão"],
    ["/api/v1/auth/password-recovery/complete", "troca de senha pelo link de uso único de 30 min (M11-05)"],
    ["/portal/v1/authority/challenge", "portal do órgão: o desafio anti-brute-force precede a credencial"],
    ["/portal/v1/authority/login", "portal do órgão: a credencial não recebe papel nem token do ERP"],
  ]);
  const PADRAO_DE_CRIACAO = /(register|signup|self|autocadastro|authority-credentials|users|tow-drivers|invit|credential)/i;

  try {
    const candidatas: string[] = [];
    const vistas: string[] = [];

    for (const [nome, srv] of [["ERP", erp], ["PORTAL", portal]] as const) {
      const percurso = percorrerApp(srv.app);

      assert.deepEqual(percurso.semCaminho, [], `${nome}: camada sem caminho textual não seria coberta pela varredura`);

      for (const rota of percurso.rotas) {
        if (rota.method !== "POST" && rota.method !== "PUT") continue;
        if (!PADRAO_DE_CRIACAO.test(rota.path)) continue;

        candidatas.push(rota.path);
        const url = srv.base + preencherParametros(rota.path, () => randomUUID());
        const resposta = await fetch(url, {
          method: rota.method,
          headers: { "content-type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(5000),
        }).catch(() => null);

        assert.notEqual(resposta, null, `${nome} ${rota.method} ${rota.path}: sem resposta`);
        const status = (resposta as Response).status;
        const motivo = PUBLICAS_PERMITIDAS.get(rota.path);

        if (motivo) {
          vistas.push(rota.path);
          // Pública por desenho, mas nunca CRIA sem ator: 2xx aqui seria autocadastro (item 025).
          assert.ok(status >= 400, `${nome} ${rota.method} ${rota.path} pública (${motivo}) respondeu ${status}`);
          continue;
        }

        assert.ok(
          status === 401 || status === 403,
          `${nome} ${rota.method} ${rota.path} respondeu ${status} sem Authorization (esperado 401 ou 403)`,
        );
      }
    }

    // Anti-vacuidade: a varredura tem de achar candidatas, inclusive as duas famílias nomeadas pelo plano.
    assert.ok(candidatas.length > 0, "nenhuma rota candidata: a varredura ficou vazia");
    assert.ok(
      candidatas.some((caminho) => caminho.includes("users")),
      `nenhuma candidata de "users" em ${JSON.stringify(candidatas)}`,
    );
    assert.ok(
      candidatas.some((caminho) => caminho.includes("authority-credentials")),
      `nenhuma candidata de "authority-credentials" em ${JSON.stringify(candidatas)}`,
    );
    assert.deepEqual(vistas, ["/api/v1/auth/invitations/accept"], "a lista de públicas vista é exatamente esta");
  } finally {
    await fechar(erp.server);
    await fechar(portal.server);
  }
});

async function subir(app: unknown): Promise<{ app: any; base: string; server: Server }> {
  const express = app as { listen: (port: number, host: string) => Server };
  const server = express.listen(0, "127.0.0.1");

  await new Promise<void>((resolve) => server.once("listening", () => resolve()));

  return { app, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

async function fechar(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function chamarPortal(base: string, caminho: string, token?: string) {
  const resposta = await fetch(base + caminho, {
    method: "GET",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(5000),
  });
  const texto = await resposta.text();

  return { status: resposta.status, body: texto ? JSON.parse(texto) : null };
}