// Arranjo comum das suítes B-AUTORIZACAO-INTERNA-DESFAZER (b-autorizacao-interna-desfazer*-db.test.ts). `node --test` roda um
// processo por arquivo: cada arquivo tem a própria base descartável, o próprio papel e o próprio nome de aplicação.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, countBlockedStatements, withApplicationName } from "./pg-barrier.js";
import { PDF_BYTES } from "./upload-fixtures.js";
import { recipientForStart } from "./release-recipient-start.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaSaidaPatio!1";
export const LEGACY_REASON = "Só eu estava no plantão da noite";
export const UNDO_REASON = "Ofício anexado era de outro veículo";
export const NOTE = "Observação só da história";
// Autorizar, desfazer, sair e sair para reparo travam o processo lendo a cadeia dele.
export const CHAIN_LOCK = "custody_hash_head";

export type Reply = { status: number; body: any };
export type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };
export type ProfileKey = "livre";
export type Org = { readonly tenantId: string; readonly account: string; readonly yardX: string; readonly yardY: string; readonly profiles: Record<ProfileKey, string> };
export type PersonKey =
  | "liberacao" | "supervisor" | "supervisor2" | "gestorUnidade" | "gestor" | "admin" | "supervisorY" | "porAutoridade" | "negado" | "supervisorB" | "consulta";

export const applicationName = buildApplicationName("desfaz");
export const databaseName = `desfaz_saida_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
export let storage: string;
export let targetUrl: string;
export let rootAdmin: any;
export let admin: any;
export let locker: any;
export let role: EphemeralRole | undefined;
export const servers: Server[] = [];
export let openServer: () => Promise<void>;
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
  storage = mkdtempSync(path.join(tmpdir(), "desfaz-saida-"));
  const target = new URL(connectionString!);
  target.pathname = `/${databaseName}`;
  targetUrl = target.toString();

  before(async () => {
    const { createPgAdapter, createPrismaClient } = await import("../../src/database/pg-connection.js");
    const { PrismaClient } = await import("@prisma/client");
    rootAdmin = createPrismaClient(connectionString!);
    await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const env = { ...process.env, DATABASE_URL: targetUrl };
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });

    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent", JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      JWT_EXPIRES_IN: "60m", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storage,
    });
    admin = createPrismaClient(targetUrl);
    locker = createPrismaClient(targetUrl);
    // Nas corridas o teste segura o processo de propósito: numa máquina carregada a espera passa dos 5 s padrão da transação e
    // viraria uma recusa por tempo, que não é o que se mede aqui.
    role = await createEphemeralRole(admin, withApplicationName(targetUrl, applicationName), (url) =>
      new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
    assert.deepEqual(await query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    await assertApplicationNamePropagated(role.client, applicationName);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../../src/app.js"),
      import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    // O limite de tentativas de login é por porta de entrada: quem entra com muita gente abre outra, em vez de afrouxá-lo.
    openServer = async () => {
      servers.push(createApp(new PrismaCoreSaasService(
        new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
        c,
      )).listen(0));
      baseUrl = await getBaseUrl(servers.at(-1)!);
    };
    await openServer();

    a = await seedOrg("a");
    b = await seedOrg("b");
    people = {
      liberacao: await person(a, "Libera", ["legacy_release_operator"], { yard: a.yardX }),
      supervisor: await person(a, "Supervisor Um", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisor2: await person(a, "Supervisor Dois", ["legacy_yard_supervisor"], { yard: a.yardX }),
      gestorUnidade: await person(a, "Gestor Unidade", ["legacy_unit_manager"], { yard: a.yardX }),
      gestor: await person(a, "Gestor", ["manager"]),
      admin: await person(a, "Administrador", ["tenant_admin"]),
      supervisorY: await person(a, "Supervisor Y", ["legacy_yard_supervisor"], { yard: a.yardY }),
      porAutoridade: await person(a, "Por Autoridade", ["legacy_yard_supervisor"], { authority: a.profiles.livre }),
      negado: await person(a, "Negado", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisorB: await person(b, "Supervisor B", ["legacy_yard_supervisor"]),
      consulta: await person(a, "Consulta", ["viewer"]),
    };
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:revert'`,
      a.tenantId, people.negado.userId);
  });

  after(async () => {
    try {
      for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await locker?.$disconnect();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
      rmSync(storage, { recursive: true, force: true });
    }
  });

}

// ── semente ──────────────────────────────────────────────────────────────────────────────────────────────────────
export async function seedOrg(tag: string): Promise<Org> {
  const slug = `desfaz-${tag}-${randomUUID().slice(0, 8)}`;
  const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
  const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
  const account = await one(
    `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
     VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
  const yard = (name: string) => one(
    `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
    tenantId, branch, name, account);
  const profile = (name: string, requirements: readonly unknown[]) => one(
    `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
     VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $3::jsonb) RETURNING id`, tenantId, name, JSON.stringify(requirements));
  return {
    tenantId, account, yardX: await yard("Pátio X"), yardY: await yard("Pátio Y"),
    profiles: {
      livre: await profile("Livre", []),
    },
  };
}

export async function person(org: Org, name: string, roles: readonly string[], reach: { yard?: string; authority?: string } = {}): Promise<Person> {
  const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
  const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, org.tenantId, name, email);
  for (const key of roles) {
    const assigned = await run(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
      org.tenantId, userId, key);
    assert.equal(assigned, 1, `perfil de sistema ${key}`);
  }
  await setReach(org.tenantId, userId, reach);
  const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../../src/modules/auth/index.js");
  await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
    findByIdForTenant: (id: string, tenantId: string) =>
      admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
  }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
  return { tenantId: org.tenantId, userId, email, name };
}

export async function setReach(tenantId: string, userId: string, reach: { yard?: string; authority?: string }, client: any = admin): Promise<void> {
  await client.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, tenantId, userId);
  await client.$executeRawUnsafe(
    `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, jurisdiction_profile_id, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $2::uuid, $2::uuid)`,
    tenantId, userId, reach.yard ? "YARD" : reach.authority ? "AUTHORITY" : "ORGANIZATION", reach.yard ?? null, reach.authority ?? null);
}

// ── rede ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function tokenOf(who: Person): Promise<string> {
  if (!who.token) {
    const { entrar } = await import("./users-seg-desativado-sessao.js");
    who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
  }
  return who.token;
}

export async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
  const versioned = method === "POST" && /^(\/impound-processes\/[^/]+\/release)\/(recipient|transport|consume|for-repair\/start)$/.exec(route);
  if (versioned) {
    const current = await call(who, "GET", versioned[1]!);
    const version = current.body?.data?.version;
    if (current.status === 200 && typeof version === "string") body = { ...(body as Record<string, unknown>), expected_version: version };
    else if (versioned[2] !== "for-repair/start" || current.status !== 404) throw new Error(`Falha lendo versão: ${current.status}`);
  }
  const form = body instanceof FormData;
  const response = await fetch(`${baseUrl}/api/v1${route}`, {
    method,
    headers: { authorization: `Bearer ${await tokenOf(who)}`, ...(form ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

export const ok = async (label: string, reply: Promise<Reply>, status: number): Promise<any> => {
  const got = await reply;
  assert.equal(got.status, status, `${label}: ${JSON.stringify(got.body)}`);
  return got.body;
};
export const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason];

export async function upload(who: Person, processId: string, documentType: string): Promise<Reply> {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "documento-com-nome-de-pessoa.pdf");
  form.set("entity_type", "custody_document");
  form.set("entity_id", processId);
  form.set("document_type", documentType);
  return call(who, "POST", "/attachments", form);
}
export const document = async (processId: string, type = "oficio", who = people.supervisor): Promise<string> =>
  (await ok(`arranjo: anexar ${type}`, upload(who, processId, type), 201)).data.id;
export const approve = (who: Person, processId: string, body: Record<string, unknown>) => call(who, "POST", `/impound-processes/${processId}/release/approve`, body);
export const read = (who: Person, processId: string) => call(who, "GET", `/impound-processes/${processId}/release`);
export const number = { authority_reference: "OF-123/2026" };

/** Veículo em custódia com uma cobrança; `paid`: já quitada. */
export async function vehicle(options: { org?: Org; profile?: ProfileKey; plate?: string; paid?: boolean } = {}): Promise<string> {
  const org = options.org ?? a;
  const processId = await one(
    `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
    org.tenantId, org.profiles[options.profile ?? "livre"], org.yardX, options.plate ?? `DSF${String(++plates).padStart(4, "0")}`);
  await run(
    `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 150, 150, 'BRL')`,
    org.tenantId, processId);
  if (options.paid ?? true) await settle(processId);
  return processId;
}
export const settle = (processId: string) => run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid`, processId);
export const recipient = { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" };
export const setRecipient = (processId: string) =>
  ok("quem retira", call(people.liberacao, "POST", `/impound-processes/${processId}/release/recipient`, recipient), 200);
export async function started(options: Parameters<typeof vehicle>[0] = {}): Promise<string> {
  const processId = await vehicle(options);
  await ok("arranjo: abrir a liberação", call(people.liberacao, "POST", `/impound-processes/${processId}/release/start`, recipientForStart), 201);
  await setRecipient(processId);
  return processId;
}
export const repairStep = (processId: string) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/for-repair/start`, {
  ...recipient, repair_deadline: new Date(Date.now() + 10 * 86_400_000).toISOString(),
});
export const consume = (processId: string) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/consume`, {});
export const release = async (processId: string): Promise<any> =>
  (await query(`SELECT * FROM impound_releases WHERE process_id = $1::uuid ORDER BY created_at DESC LIMIT 1`, processId))[0];
// Semeada: registrar pela rota ainda exige alcance da organização inteira, e o perfil do pátio só ganha isso noutro bloco.
export const checkedLegacy = (processId: string, who: Person) => run(
  `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, note, checked_by) VALUES ($1::uuid, $2::uuid, 'divergent', 'Semente', $3::uuid)`,
  who.tenantId, processId, who.userId);

export type UndoBody = { reason?: unknown; approved_at?: unknown; client_action_id?: unknown };
export const undo = (who: Person, processId: string, body: UndoBody) => call(who, "POST", `/impound-processes/${processId}/release/approve/undo`, body);
/** O pedido que a tela manda: a hora da autorização que está na linha e um id novo. */
export const seen = async (processId: string, extra: UndoBody = {}): Promise<UndoBody> => ({
  reason: UNDO_REASON, approved_at: (await release(processId)).authority_approved_at?.toISOString(), client_action_id: randomUUID(), ...extra,
});
export const history = (processId: string) => query(
  `SELECT u.* FROM release_internal_approval_undos u JOIN impound_releases r ON r.id = u.release_id WHERE r.process_id = $1::uuid ORDER BY u.undone_at, u.id`, processId);
export const undoneEvents = async (who: Person, processId: string): Promise<any[]> =>
  (await ok("lê a linha do tempo", call(who, "GET", `/impound-processes/${processId}/events`), 200)).items.filter((event: any) => event.type === "RELEASE_APPROVAL_UNDONE");
export async function authorized(who: Person, processId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const documentId = await document(processId);
  await ok("arranjo: autorizar", approve(who, processId, { ...number, document_id: documentId, ...extra }), 200);
  return documentId;
}
export async function repairReady(): Promise<string> {
  const processId = await vehicle();
  await ok("arranjo: preparar o reparo", repairStep(processId), 201);
  return processId;
}
export const kinds = {
  definitiva: { arrange: () => started(), leave: consume, inYard: "RELEASE_IN_PROGRESS", out: "RELEASED" },
  reparo: { arrange: repairReady, leave: repairStep, inYard: "ACTIVE_CUSTODY", out: "RELEASED_FOR_REPAIR" },
};
export const processStatus = async (processId: string) => (await query(`SELECT status FROM impound_processes WHERE id = $1::uuid`, processId))[0].status;

/** Tudo o que um desfazer poderia gravar, nas duas organizações. */
export const snapshot = async () => (await query(
  `SELECT (SELECT md5(string_agg(r::text, '|' ORDER BY r.id)) FROM impound_releases r) AS releases,
          (SELECT md5(string_agg(p::text, '|' ORDER BY p.id)) FROM impound_processes p) AS processes,
          (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM attachments t) AS attachments,
          (SELECT md5(string_agg(u::text, '|' ORDER BY u.id)) FROM release_internal_approval_undos u) AS undos,
          (SELECT count(*)::int FROM custody_events) AS events,
          (SELECT count(*)::int FROM impound_outbox_events) AS outbox,
          (SELECT count(*)::int FROM notifications) AS notices,
          (SELECT count(*)::int FROM audit_logs WHERE action = 'release.internal_approval_undone') AS audits`))[0];
export const approvers = () => ({ supervisor: people.supervisor, gestorUnidade: people.gestorUnidade, gestor: people.gestor, admin: people.admin });

/** Segura o processo, deixa os pedidos chegarem à trava na ordem dada e solta. */
export async function whileLocked(processId: string, steps: (tx: any) => Promise<void>): Promise<void> {
  await locker.$transaction(async (tx: any) => {
    await tx.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE`, processId);
    await steps(tx);
  }, { maxWait: 60_000, timeout: 60_000 });
}
/** `waiting` pedidos desta suíte parados na trava do processo. */
export async function blocked(waiting: number, label: string, fragment = CHAIN_LOCK): Promise<void> {
  const deadline = Date.now() + 30_000;
  while ((await countBlockedStatements(admin, { applicationName, fragment })) < waiting) {
    assert.ok(Date.now() < deadline, `${label}: não chegaram ${waiting} pedidos à trava`);
  }
}
