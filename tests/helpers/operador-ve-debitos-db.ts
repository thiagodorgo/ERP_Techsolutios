// Arranjo comum das suítes B-OPERADOR-VE-DEBITOS-LIBERACAO (b-operador-ve-debitos*-db.test.ts). `node --test` roda um processo
// por arquivo: cada arquivo tem a própria base descartável e o próprio papel.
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

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./auth-identity-fixture.js";

import { fatiaDasRotas, FATIAS, OPENED, rotasDoPercurso } from "./operador-ve-debitos-fatias.js";
import { instalarRegistroDeCaminhos, preencherParametros } from "./route-walk.js";
import { PDF_BYTES } from "./upload-fixtures.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaOperadorPatio!1";
export const OPERATOR = "legacy_yard_operator";

export type Reply = { status: number; body: any; text: string };
export type Person = { readonly tenantId: string; readonly email: string; readonly userId: string; token?: string };
export type Org = { readonly tenantId: string; readonly account: string; readonly yardX: string; readonly yardY: string; readonly profile: string };
export type PersonKey = "operador" | "operadorY" | "operadorB" | "semPatio" | "negado" | "liberacao" | "supervisor" | "admin" | "adminB";

export const databaseName = `operador_ve_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
export let storage: string;
export let target: URL;
export let rootAdmin: any;
export let admin: any;
export let role: EphemeralRole | undefined;
export let server: Server | undefined;
export let app: unknown;
export let baseUrl = "";
export let a: Org;
export let b: Org;
export let plates = 0;
export let people: Record<PersonKey, Person>;

export const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
export const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
export const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

/** Registra o `before` e o `after` do arquivo que chama. Só com `connectionString`. */
export function montarSuite(): void {
  storage = mkdtempSync(path.join(tmpdir(), "operador-ve-"));
  target = new URL(connectionString!);
  target.pathname = `/${databaseName}`;

  before(async () => {
    const { createPrismaClient } = await import("../../src/database/pg-connection.js");
    rootAdmin = createPrismaClient(connectionString!);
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

    instalarRegistroDeCaminhos(); // antes de o aplicativo nascer: guarda o caminho de cada rota para o percurso
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../../src/app.js"),
      import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../../src/modules/core-saas/repositories/index.js"),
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
      const { drainCloudUsageBestEffortForTests } = await import("../../src/modules/cloud-usage/cloud-usage.service.js");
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
}

export async function seedOrg(tag: string): Promise<Org> {
  const slug = `operador-${tag}-${randomUUID().slice(0, 8)}`;
  // Todos os módulos ligados: módulo desligado também recusa, e esconderia do T-04 uma rota que a permissão abriu.
  const { CANONICAL_MODULE_KEYS } = await import("../../src/modules/platform/platform-modules.service.js");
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
export async function person(org: Org, roleKey: string, yard?: string | null): Promise<Person> {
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
  const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../../src/modules/auth/index.js");
  await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
    findByIdForTenant: (id: string, tenantId: string) =>
      admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
  }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
  return { tenantId: org.tenantId, userId, email };
}

export async function tokenOf(who: Person): Promise<string> {
  if (!who.token) {
    const { entrar } = await import("./users-seg-desativado-sessao.js");
    who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
  }
  return who.token;
}

export async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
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
export const ok = async (label: string, reply: Promise<Reply>, status = 200): Promise<any> => {
  const got = await reply;
  assert.equal(got.status, status, `${label}: ${got.text}`);
  return got.body;
};
export const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason];
export const DENIED = [403, "permission_required"];

/** Veículo do pátio com duas cobranças lançadas pela rota: 150,00 e 80,00. */
export async function vehicle(options: { org?: Org; yard?: string; status?: string } = {}): Promise<string> {
  const org = options.org ?? a;
  const boss = org === a ? people.admin : people.adminB;
  const processId = await one(
    // A quitação de balcão (recibo v2) exige identificação completa: proprietário, placa, modelo e cor.
    `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, vehicle_model, vehicle_color, owner_name, status, entered_at, origin_authority)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Modelo', 'Cinza', 'Proprietario Teste', 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
    org.tenantId, org.profile, options.yard ?? org.yardX, `OPD${String(++plates).padStart(4, "0")}`);
  for (const unit_amount of ["150.00", "80.00"]) {
    await ok("arranjo: cobrança", call(boss, "POST", `/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount }), 201);
  }
  if (options.status) await run(`UPDATE impound_processes SET status = $2 WHERE id = $1::uuid`, processId, options.status);
  return processId;
}
export const settle = (who: Person, processId: string, amount: string) =>
  call(who, "POST", `/impound-processes/${processId}/charges/settle`, {
    account_id: a.account, payment_method: "pix", amount, client_action_id: randomUUID(), occurred_at: new Date().toISOString(),
  });
export const step = (who: Person, processId: string, action: string, body: unknown = {}) =>
  call(who, "POST", `/impound-processes/${processId}/release/${action}`, body);
export const recipient = { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" };
export async function approve(processId: string): Promise<void> {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "oficio.pdf");
  form.set("entity_type", "custody_document");
  form.set("entity_id", processId);
  form.set("document_type", "oficio");
  const documentId = (await ok("anexar o ofício", call(people.supervisor, "POST", "/attachments", form), 201)).data.id;
  await ok("o Supervisor autoriza", step(people.supervisor, processId, "approve", { authority_reference: "OF-1/2026", document_id: documentId }));
}

export const READS = ["charges", "charges/statement", "charge-comments", "entry-charges", "events", "documents", "release", "release/term"];
export const readAll = async (who: Person, processId: string): Promise<Record<string, [number, any]>> => {
  const out: Record<string, [number, any]> = {};
  for (const route of READS) {
    const got = await call(who, "GET", `/impound-processes/${processId}/${route}`);
    // O extrato diz a hora da leitura: é a única diferença admitida entre duas leituras seguidas.
    if (route === "charges/statement" && got.body) delete got.body.asOf;
    out[route] = [got.status, got.body];
  }
  return out;
};

/** Uma fatia do percurso de todas as rotas, antes e depois da concessão. Cada fatia vive num arquivo próprio. */
export function registrarFatiaDoPercurso(index: number): void {
  montarSuite();

  test(`nenhuma outra rota se abre para o operador (fatia ${index + 1} de ${FATIAS})`, async () => {
    const dir = path.join(root, "prisma", "migrations");
    const folder = readdirSync(dir).find((name) => name.endsWith("_grant_yard_operator_debts"));
    assert.ok(folder, "a migração da concessão existe");
    const lines = readFileSync(path.join(dir, folder, "migration.sql"), "utf8").replaceAll("\r\n", "\n").split("\n");
    const statements = (text: string) => text.split(";").map((item) => item.trim()).filter((item) => item && !/^(BEGIN|COMMIT)$/.test(item));
    const [revoke] = statements(lines.filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n"));
    const [grant] = statements(lines.filter((line) => !line.startsWith("--")).join("\n"));

    const all = rotasDoPercurso(app);
    assert.ok(all.length > 500, `censo estreito demais: ${all.length}`);
    const known = new Set(all.map((route) => `${route.method} ${route.path}`));
    assert.deepEqual(OPENED.filter((route) => !known.has(route)), [], "toda rota aberta esperada está no aplicativo");
    const routes = fatiaDasRotas(all, index);
    const mine = new Set(routes.map((route) => `${route.method} ${route.path}`));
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
      for (let start = 0; start < routes.length; start += 8) await Promise.all(routes.slice(start, start + 8).map(visit));
      assert.ok(refused.size > 200 / FATIAS && routes.length - refused.size > 100 / FATIAS, `medição vazia: ${refused.size} recusas em ${routes.length}`);
      return refused;
    };
    assert.equal(await run(revoke!), 2, "volta: estado de antes da concessão");
    const before = await refusedRoutes();
    assert.equal(await run(grant!), 2, "a concessão");
    const after = await refusedRoutes();
    assert.deepEqual([...before].filter((route) => !after.has(route)).sort(), OPENED.filter((route) => mine.has(route)), "só as leituras de débito e os itens da entrada se abrem");
    assert.deepEqual([...after].filter((route) => !before.has(route)), [], "nenhuma se fecha");
  });
}
