// B-CONFIGURACOES-USUARIO (F1) — a conta da própria pessoa, medida pela ROTA, com token assinado e usuários gravados no
// Postgres, sob o papel efêmero NOSUPERUSER NOBYPASSRLS (o RLS existe de verdade). Preferências em `User.ui_preferences`,
// chave `account`; sem migração.
//
//   T-01  a preferência gravada volta em outra sessão; chave fora da lista é 422 e nada muda        · CA-01 · M-01
//   T-02  gravações simultâneas preservam as quatro chaves (conta, cadastro de pessoas, filtros, alarme) · CA-02 · M-02
//   T-03  ninguém lê nem muda a conta de outra pessoa, nem com id no corpo, no endereço ou em cabeçalho · CA-03 · M-03
//   T-04b a auditoria registra a chave que mudou, nunca o apelido                                    · CA-04
//   T-05b dois apelidos iguais ao mesmo tempo: só um vence                                           · CA-05
//
// Vermelho-controle: na main as rotas não existem (404) e a gravação do filtro e a do cadastro regravam o objeto
// inteiro e apagam a chave `account` (T-02 deterministico, com a linha segura por uma transação privilegiada).
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http, { type Server } from "node:http";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

if (!url) {
  test("B-CONFIG-USUARIO conta db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const admin: PrismaClient = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenantIds: string[] = [];
  const suffix = randomUUID().slice(0, 8);

  type Seed = { id: string; tenantId: string; name: string; token: string; roles: string[] };
  const people: Record<string, Seed> = {};
  let yardName = "";
  let yardId = "";
  let signToken: (seed: Seed) => Promise<string>;
  let partyRepository: { saveProcessFilters(t: string, u: string, v: { personGap?: "missing_owner" | "owner_missing_address" }): Promise<unknown>; saveRegistryPreference(t: string, u: string, v: { kind?: string; pageSize?: number }): Promise<unknown> };

  async function call(person: Seed | null, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extraHeaders };
    if (person) headers.authorization = `Bearer ${await signToken(person)}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, text, json: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  // GET com corpo (o `fetch` não deixa): a rota tem de ignorar identidade vinda do corpo.
  function getWithBody(person: Seed, path: string, body: unknown, query = ""): Promise<{ status: number; json: Record<string, any> }> {
    return signToken(person).then(
      (token) =>
        new Promise((resolve, reject) => {
          const payload = JSON.stringify(body);
          const target = new URL(`${baseUrl}${path}${query}`);
          const request = http.request(
            { hostname: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(payload) } },
            (response) => {
              let text = "";
              response.on("data", (chunk) => (text += chunk));
              response.on("end", () => resolve({ status: response.statusCode ?? 0, json: text ? JSON.parse(text) : {} }));
            },
          );
          request.on("error", reject);
          request.end(payload);
        }),
    );
  }

  async function stored(userId: string): Promise<Record<string, any> | null> {
    const rows = await admin.$queryRaw<Array<{ ui_preferences: Record<string, any> | null }>>`SELECT ui_preferences FROM users WHERE id = ${userId}::uuid`;
    return rows[0]?.ui_preferences ?? null;
  }
  async function setStored(userId: string, value: string | null): Promise<void> {
    if (value === null) await admin.$executeRaw`UPDATE users SET ui_preferences = NULL WHERE id = ${userId}::uuid`;
    else await admin.$executeRaw`UPDATE users SET ui_preferences = ${value}::jsonb WHERE id = ${userId}::uuid`;
  }

  async function clearOwn(): Promise<void> {
    if (tenantIds.length === 0) return;
    const where = { tenant_id: { in: [...tenantIds] } };
    await admin.userAccessScope.deleteMany({ where });
    await admin.userRoleAssignment.deleteMany({ where });
    await admin.role.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });
    await admin.auditLog.deleteMany({ where });
    await admin.user.deleteMany({ where });
    await admin.yard.deleteMany({ where });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [...tenantIds] } } });
  }

  before(async () => {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    signToken = (seed) => signAccessToken({ user_id: seed.id, tenant_id: seed.tenantId, email: `${seed.name}@example.invalid`, roles: seed.roles });

    const tenantOf = async (letter: string) => {
      const tenant = await admin.tenant.create({ data: { name: `Organização Conta ${letter} ${suffix}`, slug: `conta-${letter.toLowerCase()}-${suffix}` } });
      tenantIds.push(tenant.id);
      return tenant.id;
    };
    const X = await tenantOf("X");
    const Y = await tenantOf("Y");
    yardName = `Pátio Conta ${suffix}`;
    const yard = await admin.yard.create({ data: { tenant_id: X, branch_id: await insertFilialSql(admin, X), name: yardName, address: "Rua A", address_city: "Cidade", address_state: "SP" } });

    yardId = yard.id;

    const userOf = async (key: string, tenantId: string, name: string, preferences?: object, roles = ["operator"]) => {
      const user = await admin.user.create({ data: { tenant_id: tenantId, name, email: `conta-${key}-${suffix}@example.invalid`, status: "active", ...(preferences ? { ui_preferences: preferences } : {}) } });
      const seed: Seed = { id: user.id, tenantId, name, token: "", roles };
      people[key] = seed;
      return user;
    };
    const xA = await userOf("xA", X, `Ana Conta ${suffix}`, {
      partyRegistry: { kind: "person", pageSize: 20 },
      processFilters: { personGap: "owner_missing_address" },
      authorityRemovals: { alarmSound: true },
    });
    const xB = await userOf("xB", X, `Bruno Conta ${suffix}`);
    await userOf("xC", X, `Carla Conta ${suffix}`);
    await userOf("yA", Y, `Yara Conta ${suffix}`);

    await admin.userAccessScope.create({ data: { tenant_id: X, user_id: xA.id, scope_type: "ORGANIZATION", created_by: xA.id, updated_by: xA.id } });
    await admin.userAccessScope.create({ data: { tenant_id: X, user_id: xB.id, scope_type: "YARD", yard_id: yard.id, created_by: xB.id, updated_by: xB.id } });

    const legacyAdmin = await userOf("legacyAdmin", X, `Admin Legado ${suffix}`, undefined, ["tenant_admin"]);
    const scopedAdmin = await userOf("scopedAdmin", X, `Admin de Pátio ${suffix}`, undefined, ["tenant_admin"]);
    const adminRole = await admin.role.create({ data: { tenant_id: X, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    await admin.userRoleAssignment.createMany({
      data: [legacyAdmin, scopedAdmin].map(({ id }) => ({ tenant_id: X, user_id: id, role_id: adminRole.id })),
    });
    await admin.yard.create({ data: { tenant_id: X, branch_id: await insertFilialSql(admin, X), name: `Outro Pátio ${suffix}`, address: "Rua B", address_city: "Cidade", address_state: "SP" } });
    await admin.userAccessScope.create({
      data: { tenant_id: X, user_id: scopedAdmin.id, scope_type: "YARD", yard_id: yard.id, created_by: scopedAdmin.id, updated_by: scopedAdmin.id },
    });

    role = await createEphemeralRole(admin, url);
    // O cliente global vira o papel efêmero ANTES de qualquer import que abra o Prisma da casa.
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const client = role.client;

    const [{ default: express }, { attachAuthenticatedActor }, { createAccountRouter }, { AccountService, PrismaAccountStore }, { RlsPrismaPartyRepository }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/account/account.routes.js"),
      import("../src/modules/account/account.service.js"),
      import("../src/modules/parties/party-prisma.repository.js"),
    ]);
    const service = new AccountService(new PrismaAccountStore(client));
    partyRepository = new RlsPrismaPartyRepository(client) as typeof partyRepository;
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter(async () => service));
    server = app.listen(0, "127.0.0.1");
    baseUrl = `${await getBaseUrl(server)}/api/v1`;
  });

  after(async () => {
    try {
      if (server) await closeServer(server);
      await clearOwn();
    } finally {
      try { if (role) await role.drop(); } finally { await admin.$disconnect(); }
    }
  });

  test("B-CONFIG-USUARIO T-01: a preferência gravada volta em outra sessão", async () => {
    const { xC } = people;
    const antes = await call(xC, "GET", "/me/preferences");
    assert.equal(antes.status, 200, "na main a rota dá 404");
    assert.deepEqual(antes.json.data, {});

    const gravou = await call(xC, "PATCH", "/me/preferences", { nickname: "Carlota", colorScheme: "azul", sidebarStart: "collapsed", startPage: "/work-orders", pageSize: 50, language: "es", listDensity: "compact" });
    assert.equal(gravou.status, 200);

    // Outro computador: outro token da mesma pessoa, nenhum estado no navegador.
    const outra = await call(xC, "GET", "/me/preferences");
    assert.deepEqual(outra.json.data, { nickname: "Carlota", colorScheme: "azul", sidebarStart: "collapsed", startPage: "/work-orders", pageSize: 50, language: "es", listDensity: "compact" });
    assert.deepEqual((await stored(xC.id))?.account, outra.json.data);

    // Chave fora da lista (sozinha ou junto de uma boa) e valor fora da lista: 422, e nada muda (M-01).
    for (const corpo of [{ tema: "x" }, { colorScheme: "preta", tema: "x" }, { colorScheme: "roxa" }, { pageSize: 30 }, { language: "fr" }, { listDensity: "dense" }]) {
      const recusa = await call(xC, "PATCH", "/me/preferences", corpo);
      assert.equal(recusa.status, 422, JSON.stringify(corpo));
      assert.equal(recusa.json.error.reason, "invalid_preference");
    }
    assert.deepEqual((await call(xC, "GET", "/me/preferences")).json.data, outra.json.data, "nada mudou");

    assert.equal((await call(xC, "PATCH", "/me/preferences", { listDensity: "comfortable" })).status, 200);
    assert.equal((await call(xC, "GET", "/me/preferences")).json.data.listDensity, "comfortable");
    // `null` devolve só aquela chave ao padrão; as outras ficam.
    const volta = await call(xC, "PATCH", "/me/preferences", { colorScheme: null, nickname: null, listDensity: null });
    assert.equal(volta.status, 200);
    assert.deepEqual(volta.json.data, { sidebarStart: "collapsed", startPage: "/work-orders", pageSize: 50, language: "es" });

    // Sem token, 401.
    assert.equal((await call(null, "GET", "/me/preferences")).status, 401);
    assert.equal((await call(null, "PATCH", "/me/preferences", { colorScheme: "preta" })).status, 401);
  });

  test("B-CONFIG-USUARIO T-01c: a conta mostra o nome verdadeiro, os pátios e nenhum dado da organização", async () => {
    const { xA, xB } = people;
    await call(xB, "PATCH", "/me/preferences", { nickname: "Bruninho" });
    const conta = await call(xB, "GET", "/me/account");
    assert.equal(conta.status, 200);
    assert.equal(conta.json.data.name, people.xB.name);
    assert.equal(conta.json.data.nickname, "Bruninho");
    assert.deepEqual(conta.json.data.access.yards.map((y: { name: string }) => y.name), [yardName]);
    assert.equal(conta.json.data.access.organizationWide, false);
    assert.equal(conta.json.data.hasPhoto, false);
    assert.equal(conta.text.includes(xB.tenantId), false, "a resposta não traz o id da organização");

    const ampla = await call(xA, "GET", "/me/account");
    assert.equal(ampla.json.data.access.organizationWide, true);
    assert.deepEqual(ampla.json.data.access.yards, []);
  });

  test("P-ME-ALCANCE-ANTIGO: administrador legado sem alcance gravado vê a empresa inteira", async () => {
    const conta = await call(people.legacyAdmin, "GET", "/me/account");
    assert.equal(conta.status, 200);
    assert.deepEqual(conta.json.data.access, { organizationWide: true, yards: [] });
  });

  test("P-ME-ALCANCE-ANTIGO: administrador com pátio gravado vê somente o pátio concedido", async () => {
    const conta = await call(people.scopedAdmin, "GET", "/me/account");
    assert.equal(conta.status, 200);
    assert.deepEqual(conta.json.data.access, { organizationWide: false, yards: [{ id: yardId, name: yardName }] });
  });

  test("B-CONFIG-USUARIO T-02: gravações simultâneas preservam as quatro chaves", async () => {
    const { xA } = people;
    await setStored(xA.id, JSON.stringify({ partyRegistry: { kind: "person", pageSize: 20 }, processFilters: { personGap: "owner_missing_address" }, authorityRemovals: { alarmSound: true } }));

    // (a) Sequencial: cada gravação toca só a sua chave (M-02 manda o filtro para a chave `account`).
    await call(xA, "PATCH", "/me/preferences", { colorScheme: "branca" });
    await partyRepository.saveProcessFilters(xA.tenantId, xA.id, { personGap: "missing_owner" });
    let atual = await stored(xA.id);
    assert.deepEqual(atual?.processFilters, { personGap: "missing_owner" });
    assert.deepEqual(atual?.account, { colorScheme: "branca" }, "o filtro não pisou na conta");
    assert.deepEqual(atual?.partyRegistry, { kind: "person", pageSize: 20 });
    await partyRepository.saveRegistryPreference(xA.tenantId, xA.id, { kind: "vehicle", pageSize: 100 });
    atual = await stored(xA.id);
    assert.deepEqual(atual?.partyRegistry, { kind: "vehicle", pageSize: 100 });
    assert.deepEqual(atual?.account, { colorScheme: "branca" });
    assert.deepEqual(atual?.processFilters, { personGap: "missing_owner" });
    assert.deepEqual(atual?.authorityRemovals, { alarmSound: true });

    // (b) Ao mesmo tempo, de verdade: uma transação privilegiada segura a linha; três gravadores chegam, cada um com a
    // leitura que fizeram ANTES de qualquer um dos outros gravar. Na main (ler tudo, juntar, regravar tudo) quem grava
    // por último desfaz as outras duas; aqui cada UPDATE refaz a conta em cima da linha já gravada.
    await setStored(xA.id, JSON.stringify({ partyRegistry: { kind: "person", pageSize: 20 }, processFilters: { personGap: "owner_missing_address" }, authorityRemovals: { alarmSound: true } }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => (locked = resolve));
    const holder = admin.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${xA.id}::uuid FOR UPDATE`;
        locked();
        await gate;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    await lockedPromise;

    const blocked = async (): Promise<number> => {
      const rows = await admin.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND query ILIKE '%ui_preferences%'
      `;
      return Number(rows[0].n);
    };
    const barreira = async (esperado: number): Promise<void> => {
      for (let i = 0; i < 600; i += 1) {
        if ((await blocked()) >= esperado) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`os ${esperado} gravadores não ficaram presos na linha`);
    };

    const base = await blocked();
    const conta = call(xA, "PATCH", "/me/preferences", { colorScheme: "preta" });
    await barreira(base + 1);
    const filtros = partyRepository.saveProcessFilters(xA.tenantId, xA.id, { personGap: "missing_owner" });
    await barreira(base + 2);
    const cadastro = partyRepository.saveRegistryPreference(xA.tenantId, xA.id, { kind: "vehicle", pageSize: 100 });
    await barreira(base + 3);
    release();
    await holder;
    const resposta = await conta;
    await Promise.all([filtros, cadastro]);
    assert.equal(resposta.status, 200);

    atual = await stored(xA.id);
    assert.deepEqual(atual?.account, { colorScheme: "preta" }, "a conta sobreviveu às duas gravações vizinhas");
    assert.deepEqual(atual?.processFilters, { personGap: "missing_owner" });
    assert.deepEqual(atual?.partyRegistry, { kind: "vehicle", pageSize: 100 });
    assert.deepEqual(atual?.authorityRemovals, { alarmSound: true });
  });

  test("B-CONFIG-USUARIO T-02b: coluna vazia ou com JSON null também grava e remove", async () => {
    const { xC } = people;
    for (const inicial of [null, "null", "[]", "{}", '{"outra":1}']) {
      await setStored(xC.id, inicial);
      const gravou = await call(xC, "PATCH", "/me/preferences", { colorScheme: "preta", pageSize: 100 });
      assert.equal(gravou.status, 200, `inicial ${inicial}`);
      assert.deepEqual((await stored(xC.id))?.account, { colorScheme: "preta", pageSize: 100 });
      const tirou = await call(xC, "PATCH", "/me/preferences", { colorScheme: null });
      assert.deepEqual(tirou.json.data, { pageSize: 100 });
      if (inicial === '{"outra":1}') assert.equal((await stored(xC.id))?.outra, 1, "chave alheia fica");
    }
    // O filtro e o cadastro também gravam em coluna vazia ou com JSON null.
    for (const inicial of [null, "null"]) {
      await setStored(xC.id, inicial);
      await partyRepository.saveProcessFilters(xC.tenantId, xC.id, { personGap: "missing_owner" });
      assert.deepEqual((await stored(xC.id))?.processFilters, { personGap: "missing_owner" });
    }
    await setStored(xC.id, null);
  });

  test("B-CONFIG-USUARIO T-03: ninguém lê nem muda a conta de outra pessoa", async () => {
    const { xA, xB, yA } = people;
    await call(xA, "PATCH", "/me/preferences", { colorScheme: "branca" });
    await call(xB, "PATCH", "/me/preferences", { colorScheme: "preta" });
    const antesB = JSON.stringify((await stored(xB.id))?.account);

    // Id de outra pessoa no corpo de uma LEITURA, no endereço, em cabeçalho de desenvolvimento: a conta é sempre a do token (M-03).
    const comCorpo = await getWithBody(xA, "/me/preferences", { userId: xB.id, tenantId: xB.tenantId });
    assert.equal(comCorpo.status, 200);
    assert.deepEqual(comCorpo.json.data, { colorScheme: "branca" });
    const comCorpoConta = await getWithBody(xA, "/me/account", { userId: xB.id }, `?userId=${xB.id}`);
    assert.equal(comCorpoConta.json.data.name, xA.name);
    const comEndereco = await call(xA, "GET", `/me/preferences?userId=${xB.id}&tenantId=${yA.tenantId}`);
    assert.deepEqual(comEndereco.json.data, { colorScheme: "branca" });
    const comCabecalho = await call(xA, "GET", "/me/account", undefined, { "x-tenant-id": yA.tenantId, "x-user-id": yA.id, "x-role": "tenant_admin" });
    assert.equal(comCabecalho.json.data.name, xA.name);
    // Só cabeçalho de desenvolvimento, sem token: nenhuma identidade.
    assert.equal((await call(null, "GET", "/me/account", undefined, { "x-tenant-id": xA.tenantId, "x-user-id": xA.id, "x-role": "tenant_admin" })).status, 401);

    // Escrita com id de outra pessoa: chave desconhecida, 422, e a outra pessoa não muda.
    const tentativa = await call(xA, "PATCH", "/me/preferences", { userId: xB.id, colorScheme: "grafite" });
    assert.equal(tentativa.status, 422);
    assert.equal(JSON.stringify((await stored(xB.id))?.account), antesB);
    assert.deepEqual((await stored(xA.id))?.account, { colorScheme: "branca" }, "a própria conta também não mudou");

    // Outra organização: o que a Yara grava fica na linha dela, e ela não vê ninguém da organização X.
    await call(yA, "PATCH", "/me/preferences", { colorScheme: "preta", language: "en" });
    assert.deepEqual((await call(yA, "GET", "/me/preferences")).json.data, { colorScheme: "preta", language: "en" });
    assert.equal((await call(yA, "GET", `/me/preferences?userId=${xA.id}`)).json.data.colorScheme, "preta");
    assert.deepEqual((await stored(xA.id))?.account, { colorScheme: "branca" });
    assert.equal(JSON.stringify((await stored(xB.id))?.account), antesB);

    // Um token com o id de uma pessoa de OUTRA organização (organização X, pessoa de Y) enxerga conta nenhuma: 404.
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const forjado = await signAccessToken({ user_id: yA.id, tenant_id: xA.tenantId, email: "x@example.invalid", roles: ["operator"] });
    const resposta = await fetch(`${baseUrl}/me/account`, { headers: { authorization: `Bearer ${forjado}` } });
    assert.notEqual(resposta.status, 200, "pessoa de Y dentro da organização X não lê nada");
    assert.equal((await resposta.text()).includes(yA.name), false);
  });

  test("B-CONFIG-USUARIO T-04b: a auditoria registra a chave que mudou, nunca o apelido", async () => {
    const { xC } = people;
    await setStored(xC.id, null);
    const auditCount = async () => Number((await admin.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM audit_logs WHERE tenant_id = ${xC.tenantId}::uuid AND actor_user_id = ${xC.id}::uuid AND action = 'account.preferences_changed'`)[0].n);
    const antes = await auditCount();
    const segredo = `Apelido Secreto ${suffix.slice(0, 4)}`;
    const saved = await call(xC, "PATCH", "/me/preferences", { nickname: segredo, colorScheme: "branca" });
    assert.equal(saved.status, 200);
    await call(xC, "PATCH", "/me/preferences", { nickname: null });

    const rows = await admin.$queryRaw<Array<{ action: string; entity_id: string | null; metadata: Record<string, unknown> | null }>>`
      SELECT action, entity_id, metadata FROM audit_logs
      WHERE tenant_id = ${xC.tenantId}::uuid AND actor_user_id = ${xC.id}::uuid AND action = 'account.preferences_changed'
      ORDER BY created_at
    `;
    assert.equal(rows.length, antes + 2);
    assert.deepEqual(rows[antes].metadata, { changedKeys: ["nickname", "colorScheme"], removedKeys: [] });
    assert.deepEqual(rows[antes + 1].metadata, { changedKeys: [], removedKeys: ["nickname"] });
    assert.equal(rows.every((row) => row.entity_id === xC.id), true);
    const all = await admin.$queryRaw<Array<{ texto: string }>>`SELECT (action || entity || coalesce(entity_id, '') || coalesce(metadata::text, '')) AS texto FROM audit_logs WHERE tenant_id = ${xC.tenantId}::uuid`;
    assert.equal(all.some((row) => row.texto.includes(segredo)), false, "o apelido não vai para a auditoria");
  });

  test("B-CONFIG-USUARIO T-05b: dois apelidos iguais ao mesmo tempo, só um vence", async () => {
    const { xA, xB, xC, yA } = people;
    for (const person of [xA, xB, xC]) await setStored(person.id, null);

    for (let round = 0; round < 5; round += 1) {
      const apelido = `Dupla ${suffix.slice(0, 4)} ${round}`;
      const [a, b] = await Promise.all([
        call(xA, "PATCH", "/me/preferences", { nickname: apelido }),
        call(xB, "PATCH", "/me/preferences", { nickname: apelido.toUpperCase() }),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 422], `rodada ${round}: um vence e o outro recebe 422`);
      const perdedor = a.status === 422 ? a : b;
      assert.equal(perdedor.json.error.reason, "nickname_not_allowed");
      assert.equal(perdedor.text.includes(suffix.slice(0, 4)), false, "a recusa não revela o apelido do outro");
      await call(xA, "PATCH", "/me/preferences", { nickname: null });
      await call(xB, "PATCH", "/me/preferences", { nickname: null });
    }

    // Igual ao NOME verdadeiro de outra pessoa ativa da organização.
    assert.equal((await call(xB, "PATCH", "/me/preferences", { nickname: xA.name.toLowerCase() })).status, 422);
    // Outra organização não conta.
    assert.equal((await call(xA, "PATCH", "/me/preferences", { nickname: "Mesmo Apelido" })).status, 200);
    assert.equal((await call(yA, "PATCH", "/me/preferences", { nickname: "mesmo apelido" })).status, 200);
    // Quem foi desativada deixa de bloquear.
    await admin.$executeRaw`UPDATE users SET status = 'inactive' WHERE id = ${xA.id}::uuid`;
    try {
      assert.equal((await call(xB, "PATCH", "/me/preferences", { nickname: "Mesmo Apelido" })).status, 200);
    } finally {
      await admin.$executeRaw`UPDATE users SET status = 'active' WHERE id = ${xA.id}::uuid`;
    }
  });
}
