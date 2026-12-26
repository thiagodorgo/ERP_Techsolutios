// B-OPERADOR-VE-DEBITOS-LIBERACAO — o Operador de pátio vê o que o veículo deve e conclui a liberação. PostgreSQL, pela rede
// e com SESSÃO REAL (e-mail e senha), perfil, permissão e alcance gravados no banco, aplicação sob papel NOSUPERUSER
// NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento.
//   T-02 lê os débitos do pátio dele, iguais aos que a Liberação vê, em toda situação; fora do pátio, o mesmo 404;
//   T-03 conclui a liberação vendo a dívida, e só depois de paga e autorizada por outra pessoa;
//   T-04 nenhuma outra rota do aplicativo se abre: todas, antes e depois da concessão.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { instalarRegistroDeCaminhos, percorrerApp, preencherParametros } from "./helpers/route-walk.js";
import { PDF_BYTES } from "./helpers/upload-fixtures.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaOperadorPatio!1";
const OPERATOR = "legacy_yard_operator";
// As cinco leituras de débito que o bloco abre e os itens da entrada, que o dono deu ao operador (B-J5-PERM-OPERADOR,
// D-DONO-2012-J5PERM-E-TREM). Escrita à mão: rota nova fora daqui deixa o T-04 vermelho.
const OPENED = [
  "GET /api/v1/impound-processes/:processId/charge-comments",
  "GET /api/v1/impound-processes/:processId/charges",
  "GET /api/v1/impound-processes/:processId/charges/statement",
  "GET /api/v1/impound-processes/:processId/entry-charge-options",
  "GET /api/v1/impound-processes/:processId/entry-charges",
  "GET /api/v1/impound-processes/entry-charge-preview",
  "POST /api/v1/impound-processes/:processId/entry-charges",
];

type Reply = { status: number; body: any; text: string };
type Person = { readonly tenantId: string; readonly email: string; readonly userId: string; token?: string };
type Org = { readonly tenantId: string; readonly account: string; readonly yardX: string; readonly yardY: string; readonly profile: string };
type PersonKey = "operador" | "operadorY" | "operadorB" | "semPatio" | "negado" | "liberacao" | "supervisor" | "admin" | "adminB";

if (!connectionString) {
  test("B-OPERADOR-VE-DEBITOS db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  const databaseName = `operador_ve_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const storage = mkdtempSync(path.join(tmpdir(), "operador-ve-"));
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  let rootAdmin: any;
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let app: unknown;
  let baseUrl = "";
  let a: Org;
  let b: Org;
  let plates = 0;
  let people: Record<PersonKey, Person>;

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    rootAdmin = createPrismaClient(connectionString);
    await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const env = { ...process.env, DATABASE_URL: target.toString() };
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent", JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      JWT_EXPIRES_IN: "60m", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storage,
    });
    admin = createPrismaClient(target.toString());
    role = await createEphemeralRole(admin, target.toString());
    assert.deepEqual(await query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    instalarRegistroDeCaminhos(); // antes de o aplicativo nascer: guarda o caminho de cada rota para o T-04
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    const application = createApp(new PrismaCoreSaasService(
      new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
      c,
    ));
    app = application;
    server = application.listen(0);
    baseUrl = await getBaseUrl(server);

    a = await seedOrg("a");
    b = await seedOrg("b");
    people = {
      operador: await person(a, OPERATOR, a.yardX),
      operadorY: await person(a, OPERATOR, a.yardY),
      operadorB: await person(b, OPERATOR, b.yardX),
      semPatio: await person(a, OPERATOR, null),
      negado: await person(a, OPERATOR, a.yardX),
      liberacao: await person(a, "legacy_release_operator", a.yardX),
      supervisor: await person(a, "legacy_yard_supervisor", a.yardX),
      admin: await person(a, "tenant_admin"),
      adminB: await person(b, "tenant_admin"),
    };
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key IN ('charging:read', 'charging:entry_items')`,
      a.tenantId, people.negado.userId);
  });

  after(async () => {
    try {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
      rmSync(storage, { recursive: true, force: true });
    }
  });

  async function seedOrg(tag: string): Promise<Org> {
    const slug = `operador-${tag}-${randomUUID().slice(0, 8)}`;
    // Todos os módulos ligados: módulo desligado também recusa, e esconderia do T-04 uma rota que a permissão abriu.
    const { CANONICAL_MODULE_KEYS } = await import("../src/modules/platform/platform-modules.service.js");
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, $2::text[]) RETURNING id`, slug, [...CANONICAL_MODULE_KEYS]);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const yard = (name: string) => one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
      tenantId, branch, name, account);
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, 'Livre', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id`, tenantId);
    return { tenantId, account, yardX: await yard("Pátio X"), yardY: await yard("Pátio Y"), profile };
  }

  /** `yard`: só aquele pátio; ausente: a organização inteira; `null`: nenhum alcance gravado. */
  async function person(org: Org, roleKey: string, yard?: string | null): Promise<Person> {
    const email = `${roleKey}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, org.tenantId, roleKey, email);
    const assigned = await run(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
      org.tenantId, userId, roleKey);
    assert.equal(assigned, 1, `perfil de sistema ${roleKey}`);
    if (yard !== null) {
      await run(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`,
        org.tenantId, userId, yard ? "YARD" : "ORGANIZATION", yard ?? null);
    }
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (id: string, tenantId: string) =>
        admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
    }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
    return { tenantId: org.tenantId, userId, email };
  }

  async function tokenOf(who: Person): Promise<string> {
    if (!who.token) {
      const { entrar } = await import("./helpers/users-seg-desativado-sessao.js");
      who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
    }
    return who.token;
  }

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    // A gravação da liberação exige a versão lida: o teste lê e devolve, como a tela faz.
    const versioned = method === "POST" && !(body instanceof FormData)
      && /^(\/impound-processes\/[^/]+\/release)\/(?:recipient|transport|consume|for-repair\/start)$/.exec(route);
    if (versioned) {
      const version = (await call(who, "GET", versioned[1]!)).body?.data?.version;
      if (typeof version === "string") body = { ...(body as Record<string, unknown> | undefined), expected_version: version };
    }
    const form = body instanceof FormData;
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: { authorization: `Bearer ${await tokenOf(who)}`, ...(form ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const text = await response.text();
    const json = (response.headers.get("content-type") ?? "").includes("json");
    return { status: response.status, body: json && text ? JSON.parse(text) : null, text };
  }
  const ok = async (label: string, reply: Promise<Reply>, status = 200): Promise<any> => {
    const got = await reply;
    assert.equal(got.status, status, `${label}: ${got.text}`);
    return got.body;
  };
  const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason];
  const DENIED = [403, "permission_required"];

  /** Veículo do pátio com duas cobranças lançadas pela rota: 150,00 e 80,00. */
  async function vehicle(options: { org?: Org; yard?: string; status?: string } = {}): Promise<string> {
    const org = options.org ?? a;
    const boss = org === a ? people.admin : people.adminB;
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      org.tenantId, org.profile, options.yard ?? org.yardX, `OPD${String(++plates).padStart(4, "0")}`);
    for (const unit_amount of ["150.00", "80.00"]) {
      await ok("arranjo: cobrança", call(boss, "POST", `/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount }), 201);
    }
    if (options.status) await run(`UPDATE impound_processes SET status = $2 WHERE id = $1::uuid`, processId, options.status);
    return processId;
  }
  const settle = (who: Person, processId: string, amount: string) =>
    call(who, "POST", `/impound-processes/${processId}/charges/settle`, {
      account_id: a.account, payment_method: "pix", amount, client_action_id: randomUUID(), occurred_at: new Date().toISOString(),
    });
  const step = (who: Person, processId: string, action: string, body: unknown = {}) =>
    call(who, "POST", `/impound-processes/${processId}/release/${action}`, body);
  const recipient = { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" };
  async function approve(processId: string): Promise<void> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "oficio.pdf");
    form.set("entity_type", "custody_document");
    form.set("entity_id", processId);
    form.set("document_type", "oficio");
    const documentId = (await ok("anexar o ofício", call(people.supervisor, "POST", "/attachments", form), 201)).data.id;
    await ok("o Supervisor autoriza", step(people.supervisor, processId, "approve", { authority_reference: "OF-1/2026", document_id: documentId }));
  }

  const READS = ["charges", "charges/statement", "charge-comments", "entry-charges", "events", "documents", "release", "release/term"];
  const readAll = async (who: Person, processId: string): Promise<Record<string, [number, any]>> => {
    const out: Record<string, [number, any]> = {};
    for (const route of READS) {
      const got = await call(who, "GET", `/impound-processes/${processId}/${route}`);
      // O extrato diz a hora da leitura: é a única diferença admitida entre duas leituras seguidas.
      if (route === "charges/statement" && got.body) delete got.body.asOf;
      out[route] = [got.status, got.body];
    }
    return out;
  };

  test("operador de patio le os debitos do patio dele, iguais aos da liberacao", async () => {
    const releasing = await vehicle();
    await ok("abrir a liberação", step(people.liberacao, releasing, "start", recipientForStart), 201);
    const paidInPart = await vehicle();
    await run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid AND unit_amount = 80`, paidInPart);
    const released = await vehicle();
    await ok("abrir a liberação", step(people.liberacao, released, "start", recipientForStart), 201);
    await ok("quem retira", step(people.liberacao, released, "recipient", recipient));
    await ok("receber", settle(people.liberacao, released, "230.00"));
    await approve(released);
    await ok("concluir", step(people.liberacao, released, "consume"));
    const custody = await vehicle();
    const cases: ReadonlyArray<readonly [string, string, readonly [string, string, string]]> = [
      ["a caminho do pátio", await vehicle({ status: "IN_REMOVAL" }), ["230.00", "0.00", "230.00"]],
      ["na recepção", await vehicle({ status: "RECEPTION" }), ["230.00", "0.00", "230.00"]],
      ["em custódia", custody, ["230.00", "0.00", "230.00"]],
      ["em liberação", releasing, ["230.00", "0.00", "230.00"]],
      ["pago em parte", paidInPart, ["230.00", "80.00", "150.00"]],
      ["liberado", released, ["230.00", "230.00", "0.00"]],
    ];
    for (const [label, processId, amounts] of cases) {
      const mine = await readAll(people.operador, processId);
      for (const route of READS.slice(0, 6)) assert.equal(mine[route]![0], 200, `${label} ${route}: ${JSON.stringify(mine[route])}`);
      const statement = mine["charges/statement"]![1];
      assert.deepEqual([statement.total, statement.paidTotal, statement.balance], amounts, label);
      assert.deepEqual(mine.charges![1].items.map((item: any) => item.totalAmount).sort(), ["150.00", "80.00"], label);
      assert.deepEqual(mine, await readAll(people.liberacao, processId), `${label}: igual, centavo a centavo, ao que a Liberação vê`);
    }
    const done = await readAll(people.operador, released);
    // Concluída, a liberação sai da leitura "em andamento"; o valor dela fica na linha do tempo.
    const releasedAmount = (events: any) => events.items.find((item: any) => item.type === "RELEASE").payload.settledTotal;
    assert.equal(releasedAmount(done.events![1]), "230.00", "o valor da liberação aparece");
    const term = async (who: Person) => (await ok("termo", call(who, "GET", `/impound-processes/${releasing}/release/term`))).data.charges;
    const seen = await term(people.operador);
    assert.deepEqual([seen.total, seen.items.map((item: any) => item.total).sort()], ["230.00", ["150.00", "80.00"]], "os valores do termo aparecem");

    // Fora do alcance: a resposta é a MESMA de um processo que não existe, sem valor nenhum no corpo.
    const inYardY = await vehicle({ yard: a.yardY });
    const inOrgB = await vehicle({ org: b });
    for (const route of READS.slice(0, 4)) {
      const get = (who: Person, processId: string) => call(who, "GET", `/impound-processes/${processId}/${route}`);
      const missing = await get(people.operador, randomUUID());
      assert.equal(missing.status, 404, route);
      for (const [label, who, processId] of [
        ["outro pátio", people.operador, inYardY],
        ["o vizinho no meu pátio", people.operadorY, custody],
        ["outra organização", people.operador, inOrgB],
        ["a outra organização no meu", people.operadorB, custody],
        ["sem pátio nenhum", people.semPatio, custody],
      ] as const) {
        const got = await get(who, processId);
        assert.deepEqual([got.status, got.text], [404, missing.text], `${label}: ${route}`);
      }
      assert.equal((await get(people.operadorY, inYardY)).status, 200, `controle: no próprio pátio abre (${route})`);
      assert.equal((await get(people.operadorB, inOrgB)).status, 200, `controle: na própria organização abre (${route})`);
      assert.deepEqual(reason(await get(people.negado, custody)), DENIED, `negação individual vence o perfil: ${route}`);
    }
    const hidden = await ok("linha do tempo de quem tem a negação", call(people.negado, "GET", `/impound-processes/${released}/events`));
    assert.equal(releasedAmount(hidden), null, "a negação também esconde o valor da liberação");
    const redacted = await term(people.negado);
    assert.deepEqual([redacted.total, redacted.items.map((item: any) => item.total)], [null, [null, null]], "e os valores do termo");
  });

  test("operador conclui a liberacao vendo a divida", async () => {
    const who = people.operador;
    const processId = await vehicle();
    const balance = async () => (await ok("extrato", call(who, "GET", `/impound-processes/${processId}/charges/statement`))).balance;
    await ok("o Operador abre a liberação", step(who, processId, "start", recipientForStart), 201);
    await ok("quem retira", step(who, processId, "recipient", recipient));
    assert.equal(await balance(), "230.00", "ele vê a dívida inteira");
    assert.deepEqual(reason(await settle(who, processId, "230.00")), DENIED, "ele não recebe");
    assert.deepEqual(
      reason(await step(who, processId, "approve", { authority_reference: "OF-1/2026", document_id: randomUUID() })), DENIED, "ele não autoriza");
    assert.equal((await step(who, processId, "consume")).status, 409, "sem pagar e sem autorizar não sai");

    await approve(processId);
    assert.deepEqual(reason(await step(who, processId, "consume")), [409, "release_debts_unsettled"], "autorizado, mas com débito em aberto");
    assert.equal(await balance(), "230.00", "a recusa não mexe na dívida");
    await ok("a Liberação recebe", settle(people.liberacao, processId, "230.00"));
    assert.equal(await balance(), "0.00", "ele vê que está pago");
    assert.equal((await ok("o Operador conclui", step(who, processId, "consume"))).data.status, "COMPLETED");
    const [saved] = await query(`SELECT status::text AS status FROM impound_processes WHERE id = $1::uuid`, processId);
    assert.equal(saved.status, "RELEASED");
  });

  test("nenhuma outra rota se abre para o operador", async () => {
    const dir = path.join(root, "prisma", "migrations");
    const folder = readdirSync(dir).find((name) => name.endsWith("_grant_yard_operator_debts"));
    assert.ok(folder, "a migração da concessão existe");
    const lines = readFileSync(path.join(dir, folder, "migration.sql"), "utf8").replaceAll("\r\n", "\n").split("\n");
    const statements = (text: string) => text.split(";").map((item) => item.trim()).filter((item) => item && !/^(BEGIN|COMMIT)$/.test(item));
    const [revoke] = statements(lines.filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n"));
    const [grant] = statements(lines.filter((line) => !line.startsWith("--")).join("\n"));

    const { rotas, semCaminho } = percorrerApp(app);
    assert.deepEqual(semCaminho, []);
    // As de sessão (entrar, sair, trocar senha) não têm permissão de perfil e derrubariam a própria sessão do teste.
    const routes = rotas.filter((route) => route.path.startsWith("/api/v1/") && !route.path.startsWith("/api/v1/auth/"));
    assert.ok(routes.length > 500, `censo estreito demais: ${routes.length}`);
    const refusedRoutes = async (): Promise<Set<string>> => {
      // Com a organização inteira de alcance: a trava por pátio também recusa, e esconderia uma rota que a permissão abriu.
      const who = await person(a, OPERATOR);
      await tokenOf(who); // uma entrada só, antes das leituras em paralelo
      const refused = new Set<string>();
      const visit = async (route: { method: string; path: string }) => {
        const address = preencherParametros(route.path, () => randomUUID()).slice("/api/v1".length);
        const got = await call(who, route.method, address, route.method === "GET" || route.method === "DELETE" ? undefined : {});
        assert.notEqual(got.status, 401, `${route.method} ${route.path}: a sessão tem de continuar valendo (${got.text})`);
        assert.notEqual(got.status, 429, `${route.method} ${route.path}: limite de pedidos mascara a medição`);
        const mask = ["module_not_enabled", "area_needs_whole_company"].includes(got.body?.error?.reason);
        assert.equal(mask, false, `${route.method} ${route.path}: outra trava mascara a medição (${got.text})`);
        if (got.status === 403) refused.add(`${route.method} ${route.path}`);
      };
      for (let index = 0; index < routes.length; index += 8) await Promise.all(routes.slice(index, index + 8).map(visit));
      assert.ok(refused.size > 200 && routes.length - refused.size > 100, `medição vazia: ${refused.size} recusas em ${routes.length}`);
      return refused;
    };
    assert.equal(await run(revoke!), 2, "volta: estado de antes da concessão");
    const before = await refusedRoutes();
    assert.equal(await run(grant!), 2, "a concessão");
    const after = await refusedRoutes();
    assert.deepEqual([...before].filter((route) => !after.has(route)).sort(), OPENED, "só as leituras de débito e os itens da entrada se abrem");
    assert.deepEqual([...after].filter((route) => !before.has(route)), [], "nenhuma se fecha");

    const wide = await person(a, OPERATOR);
    const processId = await vehicle();
    const base = `/impound-processes/${processId}`;
    for (const [method, route, body] of [
      ["POST", `${base}/charges/settle`, {}],
      ["POST", `${base}/settlement-receipt/${randomUUID()}/reverse`, {}],
      ["POST", `${base}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: "1.00" }],
      ["POST", `${base}/charges/removal`, {}],
      ["POST", `${base}/charge-comments`, { body: "Observação" }],
      ["GET", `${base}/charges/statement?asOf=2026-12-31`, undefined],
      ["GET", `${base}/settlement-receipts`, undefined],
      ["GET", `${base}/settlement-receipt/${randomUUID()}`, undefined],
      ["POST", `${base}/release/approve`, {}],
      ["GET", "/financial-titles", undefined],
      ["GET", "/financial-entries", undefined],
      ["GET", "/financial-accounts", undefined],
    ] as const) {
      const got = await call(wide, method, route, body);
      assert.deepEqual(reason(got), DENIED, `${method} ${route}: ${got.text}`);
      assert.equal(/150\.00|230\.00/.test(got.text), false, `${route}: a recusa não traz valor`);
    }
  });
}
